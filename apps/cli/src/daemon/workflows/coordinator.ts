import { SharedSavedSecretReferenceSelectionV1Schema } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { RunBrowserSecretFillRequestV1Schema, type RunBrowserSecretFillRequestV1 } from '@happier-dev/protocol/browser/automation/v1';
import { projectWorkflowPlanSave } from './workflowActionContext';
import { encodeWorkflowRunDefinitionRevisionV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { resolveWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { readRunDatabaseStartOutput } from '@/daemon/local/services/launch/runDatabase';
import { DISCUSSION_READ_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/actionIds';
import { DiscussionReadResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DiscussionMessageRefV1Schema } from '@happier-dev/protocol/discussions/messageRefs';
import type { WorkflowListChangeConditionV1 } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { AccountNoticeListItemV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { WorkflowMetricCrossingInputsV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { ProjectScriptRunInputV1Schema } from '@happier-dev/protocol/actions/projectScriptRunInputV1';
import { declaresWorkflowReadingReportV1, omitWorkflowReadingReportInputV1, projectWorkflowReadingReportInputV1,
  WORKFLOW_READING_RESULT_FIELD_V1 } from '@happier-dev/protocol/workflows/workflowReportDeclarationV1';
import {
  InternalTaskReadOutputSchema, InternalTaskStartAdmissionV1Schema, type InternalTaskStartAdmissionV1,
} from '@happier-dev/protocol/actions/internalTaskActions';
import {
  INTERNAL_TASK_LIST_ACTION_ID_V1, INTERNAL_TASK_READ_ACTION_ID_V1, INTERNAL_TASK_TRANSITION_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { workflowActionOnStop } from './workflowActionOnStop';
import { materializeWorkflowContainerResult } from './workflowContainerResult';
import {
  projectWorkflowRunDefinitionRevisionV1, projectWorkflowRunEditedLeafV1, projectWorkflowRunStepLimitsV1, projectWorkflowRunStepSettingsV1, initializeWorkflowRunSequenceCursorV1, readWorkflowRunLegacySequenceBoundaryV1, selectWorkflowRunSequenceCursorV1, selectWorkflowRunSequenceRevisionV1, type WorkflowRunEditedLeafV1, type WorkflowRunStepSettingsV1, type WorkflowRunEditedSequenceV1,
} from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1, BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { readWorkflowBrowserDefaultFieldsV1 } from '@happier-dev/protocol/actions/specs/browser';
import { readBrowserSurfaceSessionAccountIdV1 } from '@happier-dev/protocol/browser/session/surfaceId';
import {
  createWorkflowBrowserPreparations, hasBrowserPreparation, inheritedBrowserPreparation, readBrowserPreparationTarget,
  requiresBrowserPreparation, selectBrowserPreparation, workflowBrowserSessionId,
} from './workflowBrowserPreparation';
import { retainWorkflowRecordingBrowser } from './workflowRecordingBrowser';
import { readWrappedWorkflowSuiteTestV1, resolveWorkflowRunStartInputsV1, WorkflowInputErrorV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { projectExternalActionBrowserSessionIdV1 } from '@happier-dev/protocol/actions/executor/browser';
import { projectComparedResultValue } from '@happier-dev/protocol/execution/runs/resultContract';
import { addAbortListener } from 'node:events';
import { WorkflowDataCreationResultSchema } from '@/deployments/targets/workflowDataCreationResult';
import { DeploymentDataCreationReferenceV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createPausableWorkflowDeadline } from './workflowDeadline';
import { AUTOMATION_SHARED_CHART_CHECK_NOTICE_FAILED } from '@happier-dev/protocol/automations/automationApiV3';
import type { SharedChartCheckOccurrenceKindV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';
import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { WORKFLOW_STEP_STOPPED_BY_PERSON, readWorkflowInvocationDefinitionPinV1, workflowWaitDateSettlementReasonV1, classifyWorkflowHoldV1, classifyWorkflowReviewEntryV1, isWorkflowHoldAnsweredV1, isTerminalWorkflowInvocationLifecycleV1, projectWorkflowLoopItemDisplayLabelV1, readWorkflowWorkspaceReferenceDescriptorV1, WORKFLOW_STEP_PREPARATION_FAILED, WORKFLOW_TEST_EVENT_VALUE_MISSING, WorkflowSkippedReasonV1Schema, type WorkflowRunDefinitionRevisionV1, type WorkflowSkippedReasonV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowAcceptedSnapshotV1, WorkflowRunExecutionSeedV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { readWorkflowRunDisplayMetadataV1 } from '@happier-dev/protocol/workflows/workflowRunDisplayMetadataV1';
import type { WorkflowArtifactRevisionV1 } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { prepareWorkflowExecutionSeed, workflowCalledTestAncestors, workflowCallOwnsBrowser, WorkflowExecutionSeedError } from './executionSeed';
import { projectWorkflowWaitMetadataV1, walkWorkflowBlocks, workflowChildLists, workflowDefinitionInvocationBlocksV1, workflowGroupInvocationBlocksV1, workflowRootHandlerStartV1, WorkflowWaitEndsAtV1Schema, type WorkflowAcceptedStepExecutionSelectionV1, type WorkflowActionFieldBindingV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { listWorkflowActionFieldReferencesV1, readWorkflowActionFieldTextEncodingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { readWorkflowActionOutputSchemaV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { completeActionSchemaConditionalInput } from '@happier-dev/protocol/actions/schemaInputHints';
import { freezeWorkflowLoopLimitsV1, hasUnresolvedWorkflowValueV1, projectWorkflowFiniteActionInputV1, readWorkflowAcceptedActionStartDepthV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { prepareWorkflowAcceptedStepSelectionV1, readWorkflowSessionContinuationProducerV1, resolveWorkflowAcceptedStepSelectionV1, resolveWorkflowEngineSelectionV1, workflowActionInheritsRunPermissionModeV1, workflowActionSelectionOverridesEngineV1, WorkflowStepSelectionErrorV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { isAgentStartActionV1, resolveActionAgentStartRequestsV1, workflowActionAwaitsAgentV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { sameStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { collectMissingReviewRoundOutcomes, collectReviewRoundOutcomes } from '@happier-dev/protocol/actions/executor/review/settlement';
import { ReviewSessionInputV1Schema, ReviewSettleRoundInputV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { readReviewTryItStepPlacementV1, reviewTryItPlannerStepIdV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { projectWorkflowReviewRoundRow } from './reviewRoundSettlement';
import { ReviewRoundBindingV1Schema, ReviewBoundVerificationScopeV1Schema, type ReviewBoundVerificationScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import {
  isRetainedWorkflowSessionReviewFailure, isSplitWorkflowSessionReviewStep, projectWorkflowSessionReviewResult,
  readWorkflowSessionReviewFailure, readWorkflowSessionReviewStep,
} from './reviewSessionStep';
import { resolveWorkflowCalledPurposeV1, resolveWorkflowInvocationStructureV1, resolveWorkflowRetainedConversationAttemptV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { createWorkflowAuthoredOccurrenceLocatorV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { isWorkflowNotSetUpCodeV1, WORKFLOW_NOT_SET_UP, WORKFLOW_TESTS_FAILED } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';
import { readWorkflowStartReviewedProfiles, type WorkflowStartReviewedProfile } from '@happier-dev/protocol/actions/executor/workflowRunApproval';
import { readAdmittedReviewWorkflowDocumentV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import type { SessionInputAttention } from '@/session/services/sessionInputAttention';
import { settlePreparedBrowserRules, type RetainedWorkflowBrowserRules } from '../browser/sidecar/requestRulesOwner';
import { BROWSER_REQUEST_RULES_UNSUPPORTED, BROWSER_REQUEST_UNANSWERED } from '../browser/sidecar/preparedRequests';
import { logger } from '@/ui/logger';
import { resolveWorkflowStepResultContractV1 } from '@happier-dev/protocol/workflows';
import { readSessionWorkSuggestionRecipeV1, workSuggestionSourceReadV1 } from '@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion';
import type { WorkflowAuthoredInputV1, WorkflowAuthoredProducerRef, WorkflowBlock, WorkflowAcceptedAuthorizationV1, WorkflowCheckpointEnvelopeV1, WorkflowDefinitionV1, WorkflowMaterializedLeafV1, WorkflowFinalResultV1, WorkflowInvocationLifecycleV1, WorkflowRunInvocationIndexV1, WorkflowRunSequenceCursorV1, WorkflowContainerProgressV1, WorkflowContainerResultSelectorV1, WorkflowInvocationFrameV1, WorkflowLoopSourceSelectionV1, WorkflowLoopOutcomeV1, WorkflowRunExecutionTargetV1, WorkflowProgressEnvelopeV1, WorkflowUsageV1, WorkflowStep, WorkflowWaitLeafV1, WorkflowActionLeafV1, WorkflowNestedLeafV1, WorkflowStepExecutionSelection, WorkflowValueReference, WorkflowWorkspaceDescriptorV1, WorkflowWorkspaceProgressV1, WorkflowWorkspaceResolutionV1 } from '@happier-dev/protocol/workflows';
import { readWorkflowStepResult, readWorkflowTestStepCheckFailureV1, resolveWorkflowCodeResultContract, storeWorkflowStepResult, workflowBlockResultValuePath, workflowCodeDecisionOutput } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { workflowBlockOrdinalV1, workflowBlockReferenceLabel } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { buildWorkflowMetricNoticeCurveV1, decideWorkflowMetricAlertObservation, evaluateWorkflowMetricSeries,
  foldWorkflowMetricAlertObservations, formatWorkflowMetricMissingUpdatesNotice, formatWorkflowMetricNotice,
  observeWorkflowMetricAvailability, readWorkflowMetricAlertSeries, usesOrderedWorkflowMetricAlert,
  retainWorkflowMetricCrossingV1, workflowCheckNumberFormatOptions, type CompleteMetricPeriod, type MetricAnomalyEvaluation,
  type WorkflowMetricCrossingV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { compareWorkflowListReadingsV1, WorkflowAddressedListReadingV1Schema, WorkflowReadingV1Schema, type WorkflowAddressedListReadingV1, type WorkflowCheckReadingV1, type WorkflowCheckToldNoticeV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { findWorkflowResultPathProducer, resolveWorkflowResultPathTarget, workflowSequenceKeyV1 } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { isWorkflowSeriesCondition, selectWorkflowLoopTrailingScope, type WorkflowAuthoredResultReference, type WorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { readWorkflowJudgedGoalRevisionV1 } from '@happier-dev/protocol/workflows/workflowSessionContextV1';
import { listWorkflowMetricSeriesSeasonalities } from '@happier-dev/protocol/workflows/workflowPaidWorkActionV1';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { isDeepStrictEqual } from 'node:util';
import { NotificationsDataViewOpenV1Schema, NotificationsNotifyMeInputV1Schema, NotificationsNotifyMeResultV1Schema } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import type { HealthCheckAlertChannelV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import type { WorkflowRunAlertConditionStateV1, WorkflowMetricInvestigationEvidenceV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { prepareActionCompletionV1, projectSettledActionReadingV1, resumeActionCompletionV1, type ActionCompletionResult, type ActionCompletionRunObservation, type ActionCompletionWorkflow } from '@happier-dev/protocol/actions/actionCompletion';
import { APPROVAL_ORIGIN_SESSION_READ_PHASE } from '@/session/transport/cliActionTransport';
import { ActionApprovalRequestCreatedResultSchema, isActionOutcomeUnknownErrorCodeV1, isActionRefusedBeforeEffectV1, parseActionExecuteFailure, projectActionFailureCauseV1, SAVED_CONTENT_AUTHORSHIP_REQUIRED, type ActionApprovalRequestCreatedResult, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectTargetActionApprovalInput } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { readActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { answersTriggeringAttentionRequest, isSessionAttentionResponseActionId } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { readSessionAttentionRunCauseV1 } from '@happier-dev/protocol/automations/run-cause';
import { resolveSessionIdFromInput } from '@happier-dev/protocol/actions/executor/sessionScope';
import { ActionDefinitionV1Schema, type ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { omitPullRequestGithubStepOwnership, withWorkflowPrivateNotice, withWorkflowStepAdmissionWitness,
  type WorkflowPrivateNotice, type WorkflowStepAdmissionWitness } from './workflowActionAdmission';
import { readStepWorkSessionId, readWorkflowActionApprovalProfileId } from './workflowActionContext';
import { renderWorkflowRoleInstructions, renderWorkflowRunStartInstructions } from './workflowStepInstructions';
import { readAuthoredActionLeaf, readWorkflowStepComputerFact, readWorkflowStepSecretsFact } from './workflowStepSecrets';
import { resolveWorkflowCanvasDiscussionCreation } from './workflowCanvasDiscussionCreation';
import { ApprovalProfileSessionAttentionDecisionV1Schema } from '@happier-dev/protocol/actions';
import { SESSION_STATUS_GET_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { createActionExecutor, ActionExecuteResult, ActionExecutorContext, ActionPrepareResult, ActionCompletionRun, ActionCompletionOperation, ActionCompletionStateV1 } from '@happier-dev/protocol/actions';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createReviewEngineAdmissionReadsV1 } from '@happier-dev/protocol/actions/executor/review/engineAdmission';
import { ACTION_INVOKE_ACTION_ID_V1, ActionIdSchema, isWorkflowReviewSessionScopeAction, REVIEW_PREPARE_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, REVIEW_SETTLE_ROUND_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { deriveWorkflowSessionInputAskRequestIdV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { workflowActionApprovalIdV1, type WorkflowActionApprovalFactsV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { isWorkflowCodeFailureSettledV1, readWorkflowInvocationActionApprovalV1, WORKFLOW_SESSION_QUOTA_WAIT_REASON } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { WORKFLOW_BROWSER_CHECK_NOT_MET } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';
import { projectMachineSetupAcceptedAppBlockIds } from '@/machines/setup/acceptedAppRuns';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { createWorkflowCodeStepCommandInputV1, getWorkflowActionOutputKindV1, isAcceptedCommandExitCodeV1, readEmptyOptionalWorkflowCommandInputV1, WorkflowMachineCommandOutputV1Schema } from '@happier-dev/protocol/workflows/stepActionsV1';
import { isWorkflowExecutionRunStartAndWaitV1, PAID_AUTOMATIC_WORK_REQUIRES_PERSON, readWorkflowActionOutputRefusalV1, readWorkflowRetainedRefusedMessage } from '@happier-dev/protocol/workflows/workflowActionOutputRefusalV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { runWorkflowCodeStep, type RunWorkflowCodeStepParams, type WorkflowCodeStepPlacement } from '@/codeMode/runWorkflowCodeStep';
import type { ScriptToolConnection } from '@/codeMode/runCodeModeBroker';
import {
  createWorkflowCodeModeConnection,
  UNAVAILABLE_WORKFLOW_CODE_MODE_CONNECTION,
  type WorkflowCodeMcpApprovalRequester,
  type WorkflowCodeMcpBrokerHandle,
} from './createWorkflowCodeModeConnection';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { readWorkflowActionApprovalSettlement, type WorkflowActionApprovalContext } from './actionApproval';
import { readAutomaticDeploymentOwnersForWorkflowAction } from './workflowAutomaticDeploymentOwner';
import { isWorkflowInlineAccountReadAction, isWorkflowInlineAccountReadWithoutResult } from './actionReadRecovery';
import { WorkflowInvocationSettlementFailure } from './invocationSettlementFailure';
import { createWorkflowActionRequestIdV1 } from '@happier-dev/protocol/workflows/workflowSessionScopeV1';
import { isWorkflowEmptyPoolStartupFailure, readFailedWorkflowSessionStartup, readWorkflowSessionStartupError, WorkflowSessionTargetUnavailable } from './workflowSessionStartupFailure';
import { decodeWorkflowStepResultObservation, isWorkflowAgentFailureTerminal, projectWorkflowRefusedToolNotice, readWorkflowProjectSetupConsentHold, readWorkflowSessionReplyFailureCode, resolveWorkflowObservationDeadline, workflowSessionQuotaWaitFact, workflowPersonStoppedStepOutcome, WORKFLOW_INPUT_NOT_SENT, WORKFLOW_STEP_STOPPED_WITH_DAEMON } from './stepExecution';
import { validateExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import type { ExecutionRunResultDecodeResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { isAuthoritativeAutomationRunCancellation } from '@/daemon/automation/automationRunCancellation';
import type { WorkflowCleanupStop } from './workflowCleanupStop';
import { DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { WORKFLOW_VISITOR_REGISTER_BLOCK_V1 } from '@happier-dev/protocol/workflows/builtins/visitorExperimentRound';
import { readWorkflowVisitorVersionChoicesV1 } from '@happier-dev/protocol/workflows/workflowVisitorReleaseV1';
import { readWorkflowOriginRequester } from './workflowOriginRequester';
import type { AutomationRunCause } from '@happier-dev/protocol/automations/run-cause';
import type { LiveWorkProducerV1 } from '../lifecycle/managedActivity';
import { RequesterWorkAttributionV1Schema, type RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import type { WorkflowAcceptedOriginV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowTriggerEventValueV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';

import {
  evaluateWorkflowCondition,
  captureWorkflowConditionRuntime,
  readWorkflowAnomalySeries, usesAddressedMetricReading,
  bindAutomationWorkflowInputs,
  evaluateWorkflowStopCondition,
  selectWorkflowResultPath,
  materializeWorkflowStepInput,
  captureWorkflowDiscussionContext,
  resolveWorkflowValueReference,
  resolveWorkflowActionFieldBinding,
  isWorkflowJsonObject,
  WorkflowInputResolutionError,
  type MaterializedWorkflowStepInput,
  type WorkflowMetricReadingReference,
  type WorkflowHomeViewCheckContext,
  type WorkflowJsonValue,
  type WorkflowValueResolutionRuntime,
} from './input';
import { readWorkflowMemberPositionV1, readWorkflowMemberSlotV1, readWorkflowSequenceMemberV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { findWorkflowStepById } from './workflowDefinitionTraversal';
import { projectWorkflowPaidWorkResult, WORKFLOW_PAID_WORK_RETAINED_LIFECYCLES } from './paidWorkAction';
import { WorkflowPaidWorkSourceOutputV1Schema, type WorkflowPaidWorkSourceV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import type { WorkflowWorkspaceSource } from './resolveWorkflowWorkspace';
import {
  resolveWorkflowConversationBinding,
  resolveWorkflowConversationSelection,
  workflowConversationAdmissionKey,
  workflowBodyOwnsConversation,
  type WorkflowConversationBinding,
  type WorkflowConversationTargetClass,
} from './workflowConversation';
import {
  createWorkflowProducerBinding,
  readWorkflowLoopBodyFrame,
  readWorkflowProducerAtLocation,
  workflowStepsBeforeInvocation,
  resolveWorkflowProducerInFrame,
  resolveWorkflowBranchLeafOccurrence,
  findWorkflowRootReferenceCompletionIndex,
  resolveWorkflowInvocationStructure,
  type WorkflowInvocationBindingRow,
  type WorkflowProducerBinding,
  type WorkflowStepProducerBinding,
  type WorkflowScopeFrame,
} from './workflowScopeBinding';

type WorkflowInvocationPath = WorkflowProgressEnvelopeV1['invocationPath'];
export type WorkflowConversationWorkspace = Pick<WorkflowWorkspaceDescriptorV1, 'machineId' | 'directory'>;

export type WorkflowCoordinatorInvocation = Readonly<{
  key: string;
  /** Opaque persisted row id. It is deliberately distinct from the deterministic invocation key. */
  recordId: string;
  sequence?: string;
  /** Stable logical identity retained across explicit retry attempts. */
  logicalInvocationRecordId?: string;
  runId: string;
  blockId: string;
  /** Internal structural parent key; never projected into authored JSON. */
  parentKey?: string;
  /** Deterministic structural slot under parent, encoded as canonical decimal. */
  memberOrdinal?: string;
  path: WorkflowInvocationPath;
  attempt: number;
  acceptedAtMs: number;
  contentRevision?: string;
  blockKind?: WorkflowProgressEnvelopeV1['blockKind'];
  answerRecording?: WorkflowProgressEnvelopeV1['answerRecording'];
  outsideServiceOrigins?: WorkflowProgressEnvelopeV1['outsideServiceOrigins'];
  definitionRevision?: WorkflowProgressEnvelopeV1['definitionRevision'];
  review?: WorkflowProgressEnvelopeV1['review'];
  resultProvenance?: WorkflowProgressEnvelopeV1['resultProvenance'];
  alertConditionStates?: WorkflowProgressEnvelopeV1['alertConditionStates'];
  alertHistoryUnknown?: WorkflowProgressEnvelopeV1['alertHistoryUnknown'];
  checkReading?: WorkflowCheckReadingV1;
  lifecycle: WorkflowInvocationLifecycleV1;
  result?: WorkflowJsonValue;
  reading?: WorkflowProgressEnvelopeV1['reading'];
  replyOutcome?: WorkflowProgressEnvelopeV1['replyOutcome'];
  usage?: WorkflowUsageV1;
  reason?: string;
  reasonMessage?: string;
  reasonDetails?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['details'];
  failureCause?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause'];
  runtimeIssueV1?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['runtimeIssueV1'];
  validationIssues?: WorkflowProgressEnvelopeV1['validationIssues'];
  sessionPermissionPending?: boolean;
  execution?: WorkflowProgressEnvelopeV1['execution'];
  sharedConversationInvocationRecordId?: WorkflowProgressEnvelopeV1['sharedConversationInvocationRecordId'];
  observationDeadline?: WorkflowProgressEnvelopeV1['observationDeadline'];
  previousAttemptRecordId?: string;
  recovery?: WorkflowProgressEnvelopeV1['recovery'];
  input?: WorkflowAuthoredInputV1;
  judgedGoalRevision?: string | null;
  discussionReplyTo?: WorkflowProgressEnvelopeV1['discussionReplyTo'];
  resultContract?: WorkflowProgressEnvelopeV1['resultContract'];
  poolCapacityWait?: WorkflowProgressEnvelopeV1['poolCapacityWait'];
  wait?: WorkflowProgressEnvelopeV1['wait'];
  workspace?: WorkflowWorkspaceProgressV1;
  frame?: WorkflowInvocationFrameV1;
  container?: WorkflowContainerProgressV1;
  containerResult?: WorkflowContainerResultSelectorV1;
}>;

/** An edit won the first-admission CAS. Choose again before doing any work. */
export class WorkflowStepRevisionChanged extends Error {}

export function readPinnedWorkflowStepRevision(invocation: WorkflowCoordinatorInvocation | undefined): WorkflowRunDefinitionRevisionV1 | undefined {
  return invocation ? readWorkflowInvocationDefinitionPinV1(invocation, invocation.lifecycle) : undefined;
}

export type WorkflowCoordinatorStore = Readonly<{
  readEditedSequence?: (key: string, blocks: readonly WorkflowBlock[], offset: number) => WorkflowRunEditedSequenceV1 | undefined;
  /** An admitted piece reads its pinned revision. An unadmitted piece reads the current one. */
  selectDefinitionRevision?: (input: Readonly<{
    sourceKey: string;
    blockId: string;
    invocation: WorkflowCoordinatorInvocation | undefined;
    sequenceRevision?: WorkflowRunDefinitionRevisionV1;
    expectedDefinitionRevision?: WorkflowRunDefinitionRevisionV1;
  }>) => Promise<Readonly<{ revision: WorkflowRunDefinitionRevisionV1; settings?: WorkflowRunStepSettingsV1; leaf?: WorkflowRunEditedLeafV1; insertedLeaf?: WorkflowMaterializedLeafV1; agentEdited?: boolean; omitted?: boolean }>>;
  confirmReviewHolds: (params: Readonly<{ runId: string; recordIds: readonly string[] }>) => Promise<Readonly<{
    revision: number;
    control: 'running' | 'pause_requested' | 'cancel_requested';
    rows: readonly WorkflowCoordinatorInvocation[];
  }>>;
  admitReplacement: (params: Readonly<{ prior: WorkflowCoordinatorInvocation; recordId: string }> & (
    | Readonly<{ kind: 'review'; input: WorkflowAuthoredInputV1 }>
    | Readonly<{ kind: 'retry' }>
  )) => Promise<WorkflowCoordinatorInvocation>;
  read: (key: string) => WorkflowCoordinatorInvocation | undefined | Promise<WorkflowCoordinatorInvocation | undefined>;
  readCurrent: (params: Readonly<{
    runId: string;
    blockId: string;
    scope: WorkflowInvocationPath['scope'];
    parentKey?: string;
    memberOrdinal: string;
  }>) => WorkflowCoordinatorInvocation | undefined | Promise<WorkflowCoordinatorInvocation | undefined>;
  readByLogicalInvocation: (logicalInvocationRecordId: string) => WorkflowCoordinatorInvocation | undefined | Promise<WorkflowCoordinatorInvocation | undefined>;
  readInvocationBindingRow: (recordId: string) => Promise<WorkflowInvocationBindingRow | undefined>;
  /** Opaque current member indices, ordered by structural ordinal. `openContent` also loads their rows, for reads that follow. */
  listCurrentMembers: (parentKey: string, openContent?: boolean) => Promise<readonly WorkflowRunInvocationIndexV1[]>;
  listByLifecycle: (params: Readonly<{
    runId: string;
    lifecycles: readonly WorkflowInvocationLifecycleV1[];
  }>) => readonly WorkflowCoordinatorInvocation[] | Promise<readonly WorkflowCoordinatorInvocation[]>;
  ensureIntent: (invocation: WorkflowCoordinatorInvocation & Readonly<{
    blockKind: WorkflowProgressEnvelopeV1['blockKind'];
    /** The current definition used to select an older piece revision. */
    expectedDefinitionRevision?: WorkflowRunDefinitionRevisionV1;
    /** The top-level sequence can finish with this exact skipped admission. */
    advanceFrontierTo?: number;
  }>) => Promise<WorkflowCoordinatorInvocation>;
  commitFact: (params: Readonly<{
    key: string;
    lifecycle: WorkflowInvocationLifecycleV1;
    /** The selected settings reach the first-admission boundary with this fact. */
    definitionRevision?: WorkflowProgressEnvelopeV1['definitionRevision'];
    expectedDefinitionRevision?: WorkflowRunDefinitionRevisionV1;
    /** The top-level sequence can finish with this exact successful fact. */
    advanceFrontierTo?: number;
    /** A dispatched Action reported a terminal result after Stop swept the admitted row. */
    retainStoppedActionSettlement?: true;
    retireRefusedPoolStartup?: string;
    answerRecording?: WorkflowProgressEnvelopeV1['answerRecording'];
    suiteAnswerRecording?: import('@happier-dev/protocol/workflows/workflowProgressV1').WorkflowSuiteAnswerRecordingResultV1;
    outsideServiceOrigins?: WorkflowProgressEnvelopeV1['outsideServiceOrigins'];
    review?: WorkflowProgressEnvelopeV1['review'];
    resultProvenance?: WorkflowProgressEnvelopeV1['resultProvenance'];
    alertConditionStates?: WorkflowProgressEnvelopeV1['alertConditionStates'];
    checkReading?: WorkflowCheckReadingV1;
    result?: WorkflowJsonValue;
    reading?: WorkflowProgressEnvelopeV1['reading'];
    observedStepImageCount?: number;
    replyOutcome?: WorkflowProgressEnvelopeV1['replyOutcome'];
    usage?: WorkflowUsageV1;
    /** Private invocation-scoped request state; never a selected step result. */
    interaction?: WorkflowJsonValue;
    sessionPermissionPending?: boolean;
    reason?: string;
    reasonMessage?: string;
    observedAgentTurns?: number;
    poolCapacityWait?: WorkflowProgressEnvelopeV1['poolCapacityWait'];
    reasonDetails?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['details'];
    failureCause?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause'];
    runtimeIssueV1?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['runtimeIssueV1'];
    validationIssues?: WorkflowProgressEnvelopeV1['validationIssues'];
    execution?: WorkflowProgressEnvelopeV1['execution'];
    sharedConversationInvocationRecordId?: WorkflowProgressEnvelopeV1['sharedConversationInvocationRecordId'];
    observationDeadline?: WorkflowProgressEnvelopeV1['observationDeadline'];
    input?: WorkflowAuthoredInputV1;
    discussionReplyTo?: WorkflowProgressEnvelopeV1['discussionReplyTo'];
    resultContract?: WorkflowProgressEnvelopeV1['resultContract'];
    wait?: WorkflowProgressEnvelopeV1['wait'];
    workspace?: WorkflowWorkspaceProgressV1;
    container?: WorkflowContainerProgressV1;
    containerResult?: WorkflowContainerResultSelectorV1;
  }>) => Promise<WorkflowCoordinatorInvocation>;
  readonly hasAgentStepWorkCapacity?: boolean;
  admitAgentStep?: (fact: Readonly<{
    key: string;
    input?: WorkflowAuthoredInputV1;
    workspace?: WorkflowWorkspaceProgressV1;
  }>, signal?: AbortSignal) => Promise<WorkflowCoordinatorInvocation>;
  readContainerResult: (record: WorkflowCoordinatorInvocation,
    resolveWorkflowOutput?: (record: WorkflowCoordinatorInvocation) => Promise<WorkflowJsonValue>,
  ) => WorkflowJsonValue | undefined | Promise<WorkflowJsonValue | undefined>;
  commitContainerResult: (params: Readonly<{
    key: string; container?: WorkflowContainerProgressV1; result?: WorkflowJsonValue; advanceFrontierTo?: number;
  }>) => Promise<WorkflowCoordinatorInvocation>;
  commitSharedConversation: (params: Readonly<{
    scopeOwnerKey: string;
    targetClass: WorkflowConversationTargetClass;
    invocationRecordId: string;
    replacesExecution?: WorkflowProgressEnvelopeV1['execution'];
  }>) => Promise<void>;
  readFrontier: () => WorkflowCheckpointEnvelopeV1['frontier'] | Promise<WorkflowCheckpointEnvelopeV1['frontier']>;
  commitFrontier: (params: Readonly<{ nextBlockOrdinal: number; ordered?: true; sequenceCursor?: WorkflowRunSequenceCursorV1 }>) => Promise<void>;
  readControl: (runId: string) => Promise<'running' | 'pause_requested' | 'cancel_requested'>;
  /** Returns false when this store created the Run fresh and has observed zero failed invocations. */
  hasRecordedFailure?: () => boolean | undefined | Promise<boolean | undefined>;
}>;

export type WorkflowStepExecutionResult = (
  | Readonly<{
      kind: 'completed';
      result?: WorkflowJsonValue;
      consumedImageCount?: number;
      usage?: WorkflowUsageV1;
      /** Native Execution Run results are already decoded; Session results remain exact assistant text. */
      resultEncoding?: 'raw_text' | 'typed';
      refusalNotice?: Pick<import('@happier-dev/protocol/execution/runs/responseSchemas').ExecutionRunError, 'code' | 'message'>;
    }>
  | Readonly<{ kind: 'failed'; code: string; message?: string; reasonDetails?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['details']; runtimeIssueV1?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['runtimeIssueV1']; failureCause?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause']; usage?: WorkflowUsageV1 }>
  | Readonly<{ kind: 'needs_attention'; code: string; message?: string; runtimeIssueV1?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['runtimeIssueV1']; failureCause?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause']; usage?: WorkflowUsageV1 }>
  | Readonly<{ kind: 'cancelled'; code?: string; failureCause?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause']; usage?: WorkflowUsageV1 }>
  | Readonly<{ kind: 'outcome_uncertain'; code: string; failureCause?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause']; usage?: WorkflowUsageV1 }>
) & Readonly<{ replyOutcome?: WorkflowProgressEnvelopeV1['replyOutcome'] }>;

type WorkflowStepApprovalResume = (invocation: WorkflowProgressEnvelopeV1) => Promise<WorkflowStepExecutionResult>;

export type WorkflowStepExecutor = (params: Readonly<{
  runId: string;
  reviewVerification?: ReviewBoundVerificationScopeV1;
  source?: WorkflowAcceptedSnapshotV1['source'];
  /** Where the step stands: `$root`, or the Workflow inside this one that holds it. */
  sourceKey?: string;
  agentEdited?: boolean;
  frozenChildrenSavedBy?: WorkflowAcceptedSnapshotV1['frozenChildrenSavedBy'];
  automationCause?: AutomationRunCause;
  workflowApprovalProfileSource?: WorkflowMaterializedLeafV1['approvalProfileSource'];
  startedBy?: WorkflowAcceptedSnapshotV1['startedBy'];
  startReviewedProfile?: WorkflowStartReviewedProfile;
  step: WorkflowStep;
  /** Purpose retained by the invocation that admitted this turn. */
  turnPurpose?: WorkflowAuthoredInputV1['turnPurpose'];
  /** Role projected by the same source-qualified materialized leaf as execution selection. */
  role?: WorkflowMaterializedLeafV1['role'];
  admittedPresetSecretBindingsV1?: WorkflowMaterializedLeafV1['admittedPresetSecretBindingsV1'];
  initialTriggers?: WorkflowMaterializedLeafV1['initialTriggers'];
  /** The step's visible ordinal (`workflowBlockOrdinalV1`), exactly as its heading and map node show it. */
  stepOrdinal?: string;
  /** Automatic title when another accepted step continues a newly created Session. */
  readSharedSessionTitle?: () => string | undefined;
  invocation: WorkflowProgressEnvelopeV1;
  /** Physical attempt row; exact input identities change across retries. */
  invocationRecordId?: string;
  recoveryPreviousExecution?: WorkflowProgressEnvelopeV1['execution'];
  /** A stopped input cannot be rejoined, even when reusing its conversation. */
  recoveryAfterPersonStop?: true;
  /** The person asked for another version of a reviewed result, so the previous attempt had finished. */
  reviewGeneration?: true;
  recoveryPreviousWorkspace?: WorkflowWorkspaceDescriptorV1;
  input: MaterializedWorkflowStepInput;
  execution: WorkflowMaterializedLeafV1['selection'];
  /** Concrete participant frozen by the accepted Run, never a fresh picker read. */
  participant?: WorkflowMaterializedLeafV1['participant'];
  /** One immutable execution placement frozen at Run admission. */
  executionTarget: WorkflowRunExecutionTargetV1;
  workspace: WorkflowWorkspaceDescriptorV1;
  sessionStartBaseProvenance?: ActionExecutorContext['sessionStartBaseProvenance'];
  /** Explicit empty tool list enforced by the coordinator for tool-free decisionMode steps. */
  tools?: readonly [];
  /** Opaque preparation produced by the target's canonical conversation owner before workspace effects. */
  preparedStep?: unknown;
  producerBinding?: WorkflowStepProducerBinding;
  conversationBinding?: WorkflowConversationBinding;
  originSessionId?: string;
  origin?: WorkflowAcceptedOriginV1;
  /** Supplied only when ORC's real offered-row consumer is wired. */
  onOriginInputOffered?: (execution: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'session' }>, renderedText: string) => Promise<void>;
  /** Immutable authority admitted with the Run; leaf adapters reject broader effective requests. */
  authorization: WorkflowAcceptedAuthorizationV1;
  /** Reconstructed admission has no durable correspondence and may only locate/observe prior effects. */
  observationOnly?: boolean;
  /** An earlier attempt recorded this origin input but not its acceptance; sending it again names the same input. */
  offeredOriginText?: string;
  item?: Readonly<{ value: WorkflowJsonValue; index: number; position: number; count: number }>;
  iteration?: Readonly<{ index: number; position: number; count: number; stopReason: WorkflowJsonValue | null }>;
  onInputAccepted: (execution: Exclude<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'session_ready' }>, acceptedAtMs?: number) => Promise<number | void>;
  onSessionReady?: (execution: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'session_ready' }>) => Promise<void>;
  /** Origin observation reads the canonical Run control before waiting for host dispatch. */
  readOriginInputControl?: () => Promise<'running' | 'pause_requested' | 'cancel_requested'>;
  /** Durable admission fence after preparation, immediately before releasing input. */
  beforeInputAdmission: (renderedText?: string) => Promise<void>;
  onPoolCapacityWait?: (wait: NonNullable<WorkflowProgressEnvelopeV1['poolCapacityWait']>, observe?: () => Promise<void>) => Promise<void>;
  /** A native start for this invocation, keyed in its actual conversation. */
  onAgentTurnStarted?: (conversationId: string, turnId: string) => void;
  /** Exact pre-terminal Workflow fact emitted by its execution owner. */
  onExecutionObservation?: (observation: Readonly<{
    execution: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'detached_run' | 'action' }>;
    setupConsentOutput?: Readonly<{ operation: import('@happier-dev/protocol/actions/operations/v1').ActionOperationSnapshotV1 }>;
    usage?: WorkflowUsageV1;
    observationDeadline?: WorkflowProgressEnvelopeV1['observationDeadline'];
  }> | Readonly<{
    execution: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'session' }>;
    sessionInputAttention: SessionInputAttention;
    observationDeadline?: WorkflowProgressEnvelopeV1['observationDeadline'];
  }> | Readonly<{
    execution: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'session' }>;
    sessionQuotaWait: NonNullable<NonNullable<WorkflowProgressEnvelopeV1['reason']>['runtimeIssueV1']>;
  }>) => Promise<void>;
  /** Keeps the detached step's question store and observation alive through approval settlement. */
  onApprovalHeld?: (release: () => void, resume: WorkflowStepApprovalResume) => void;
  signal?: AbortSignal;
}>) => Promise<WorkflowStepExecutionResult>;

export type WorkflowStepPreparer = (params: Readonly<{
  runId: string;
  source?: WorkflowAcceptedSnapshotV1['source'];
  step: WorkflowStep;
  role?: WorkflowMaterializedLeafV1['role'];
  admittedPresetSecretBindingsV1?: WorkflowMaterializedLeafV1['admittedPresetSecretBindingsV1'];
  initialTriggers?: WorkflowMaterializedLeafV1['initialTriggers'];
  /** The step's visible ordinal (`workflowBlockOrdinalV1`), exactly as its heading and map node show it. */
  stepOrdinal?: string;
  invocation: WorkflowProgressEnvelopeV1;
  invocationRecordId?: string;
  recoveryPreviousExecution?: WorkflowProgressEnvelopeV1['execution'];
  recoveryPreviousWorkspace?: WorkflowWorkspaceDescriptorV1;
  /** The accepted leaf's selection includes the admitted Session birth settings. */
  execution: WorkflowStepExecutionSelection & Pick<WorkflowAcceptedStepExecutionSelectionV1, 'helperQuietReport' | 'sessionMessageCollect' | 'workspaceWrites'>;
  participant?: WorkflowMaterializedLeafV1['participant'];
  executionTarget: WorkflowRunExecutionTargetV1;
  producerBinding: WorkflowProducerBinding;
  conversationBinding?: WorkflowConversationBinding;
  automationCause?: AutomationRunCause;
  originSessionId?: string;
  origin?: WorkflowAcceptedOriginV1;
  unavailablePoolMachines?: Set<string>;
  onPoolCapacityWait?: (wait: NonNullable<WorkflowProgressEnvelopeV1['poolCapacityWait']>, observe?: () => Promise<void>) => Promise<void>;
  onOriginInputOffered?: NonNullable<Parameters<WorkflowStepExecutor>[0]['onOriginInputOffered']>;
  authorization: WorkflowAcceptedAuthorizationV1;
  item?: Readonly<{ value: WorkflowJsonValue; index: number; position: number; count: number }>;
  iteration?: Readonly<{ index: number; position: number; count: number; stopReason: WorkflowJsonValue | null }>;
  signal?: AbortSignal;
}>) => Promise<Readonly<{
  conversationWorkspace?: WorkflowConversationWorkspace;
  freshSession?: true;
  freshSessionWorkspace?: WorkflowConversationWorkspace;
  poolWorkerStart?: WorkflowWorkspaceProgressV1['poolWorkerStart'];
  preparedStep?: unknown;
  failure?: Readonly<{ kind: 'failed' | 'needs_attention'; code: string; reasonDetails?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['details'] }>;
}>>;

export type WorkflowWorkspaceResolver = (params: Readonly<{
  runId: string;
  definition: WorkflowDefinitionV1;
  step: Pick<WorkflowStep, 'id' | 'execution'> & Partial<Pick<WorkflowActionLeafV1, 'actionId'>>;
  invocation: WorkflowCoordinatorInvocation;
  scope: WorkflowInvocationPath['scope'];
  producerBinding: WorkflowProducerBinding;
  taskStart?: InternalTaskStartAdmissionV1;
  resolveBaseRevision?: (reference: Extract<WorkflowValueReference, { kind: 'result' }>) => Promise<WorkflowJsonValue>;
  conversationBinding?: WorkflowConversationBinding;
  defaultWorkspaceOwner?: WorkflowCoordinatorInvocation;
  useConversationWorkspace?: boolean;
  conversationWorkspace?: WorkflowConversationWorkspace;
  freshSessionWorkspace?: WorkflowConversationWorkspace;
  poolWorkerStart?: WorkflowWorkspaceProgressV1['poolWorkerStart'];
  sessionCreationKey?: string;
  projectWorkspace?: WorkflowWorkspaceSource;
  publishProjectWorkspaceWithAdmission?: true;
  ensurePersisted?: () => Promise<WorkflowCoordinatorInvocation>;
}>) => Promise<WorkflowWorkspaceResolutionV1 & {
  publishWithAdmission?: true;
  sessionStartBaseProvenance?: ActionExecutorContext['sessionStartBaseProvenance'];
}>;

export type WorkflowActionStepReview = Readonly<{
  actionRecordId: string;
  trackPreparation: <T>(prepare: () => Promise<T>) => Promise<T>;
  read: () => Promise<WorkflowCoordinatorInvocation | undefined>;
  ask: (question: WorkflowActionApprovalFactsV1) => Promise<WorkflowCoordinatorInvocation>;
}>;

export type WorkflowActionExecutor = Readonly<{
  observeMessageDelivery?: (
    execution: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'action' }>,
    signal?: AbortSignal,
  ) => ReturnType<typeof import('./invocationRecoveryObserver').prepareWorkflowMessageDeliveryObservation>;
  executor: Pick<ReturnType<typeof createActionExecutor>, 'prepare'>
    & Partial<Pick<ReturnType<typeof createActionExecutor>, 'requestApprovalForAdmittedInvocation'>>;
  resolveBrowserFill?: (input: Record<string, WorkflowJsonValue>, invocationRecordId: string, machineId: string) =>
    Promise<RunBrowserSecretFillRequestV1 | undefined>;
  /** Settles a launch refusal or lets the coordinator run the local script. */
  prepareCodeStep?: (input: WorkflowJsonValue, context: ActionExecutorContext, review: WorkflowActionStepReview) =>
    Promise<Extract<ActionPrepareResult, { kind: 'settled' }> | undefined>;
  prepareStep?: (actionId: ActionId, input: WorkflowJsonValue, context: ActionExecutorContext, review: WorkflowActionStepReview) =>
    ReturnType<WorkflowActionExecutor['executor']['prepare']>;
  /** Host-owned role projection, snapshotted before effects; never an authored result policy. */
  prepareResultCapture?: (actionId: string) => Promise<((output: WorkflowJsonValue) => WorkflowJsonValue | undefined) | undefined>;
  /** Combined target spec + role-projection lookup for Workflow steps (eliminates action.spec.get round-trip). */
  prepareTargetAction?: (actionId: string, context?: ActionExecutorContext, suiteDatabaseSetup?: boolean) => Promise<Readonly<{
    setupRefusal?: Readonly<{ code: string; message: string }>;
    captureResult?: (output: WorkflowJsonValue) => WorkflowJsonValue | undefined;
    definition?: ActionDefinitionV1 | null;
  }>>;
  /** Observes the exact approval or retires a reclaimed live-only hold whose waiter is gone. */
  observeApproval?: (params: Readonly<{ artifactId: string; actionRequestId: string; actionId?: string;
    workflowTarget?: Readonly<{ runId: string; qualifiedActionId: string }>;
    authorization?: WorkflowAcceptedAuthorizationV1; signal: AbortSignal;
    onApproved?(): Promise<void>;
  }>) => Promise<ActionExecuteResult>;
  buildContext: (params: Readonly<{ runId: string; invocationRecordId?: string; authorization: WorkflowAcceptedAuthorizationV1;
    source?: WorkflowAcceptedSnapshotV1['source']; sourceKey?: string; frozenChildrenSavedBy?: WorkflowAcceptedSnapshotV1['frozenChildrenSavedBy'];
    triggerEventValues?: readonly WorkflowTriggerEventValueV1[];
    agentEdited?: boolean;
    workDepth: number; originSessionId?: string; visibleTeamId?: string | null; workspace: WorkflowWorkspaceDescriptorV1;
    origin?: WorkflowAcceptedOriginV1;
    automationId?: string;
    automationCause?: AutomationRunCause;
    sessionStartup?: true;
    approvalProfileId?: string | null;
    workflowApprovalProfileSource?: ActionExecutorContext['workflowApprovalProfileSource'];
    startReviewedProfile?: WorkflowStartReviewedProfile;
    role?: WorkflowMaterializedLeafV1['role'];
    inputRoles?: WorkflowMaterializedLeafV1['inputRoles'];
    /** The Run's own finished steps; an Action step alone names Sessions through them. */
    readFinishedSteps?: () => Promise<readonly WorkflowCoordinatorInvocation[]>;
    signal?: AbortSignal }>) => Promise<ActionExecutorContext>;
  observeRun: (run: ActionCompletionRun, params: Readonly<{ workspace: WorkflowWorkspaceDescriptorV1;
    signal?: AbortSignal }>) => Promise<ActionCompletionRunObservation>;
  observeOperation?: (operation: ActionCompletionOperation, params: Readonly<{ signal?: AbortSignal; terminalOnly?: true }>) => Promise<unknown>;
  cancelOperation?: (operation: ActionCompletionOperation, params: Readonly<{ signal?: AbortSignal }>) =>
    Promise<import('@happier-dev/protocol/actions/operations/v1').ActionOperationCancelV1Response>;
  observeWorkflow?: (workflow: ActionCompletionWorkflow, context: ActionExecutorContext) => Promise<unknown>;
  /** Opens a requester-scoped runner MCP broker for Workflow `kind: 'code'` steps. */
  openCodeModeMcpBroker?: (params: Readonly<{
    directory: string;
    context: ActionExecutorContext;
    signal: AbortSignal;
    requestApproval?: WorkflowCodeMcpApprovalRequester;
  }>) => Promise<WorkflowCodeMcpBrokerHandle>;
}>;

export type WorkflowAcceptedAuthorizationCurrentness = (params: Readonly<{
  authorization: WorkflowAcceptedAuthorizationV1;
  signal?: AbortSignal;
  onCredentialNotCurrent?: () => void;
}>) => boolean | Promise<boolean>;

export type WorkflowCoordinatorResult = Readonly<{
  state: 'succeeded' | 'skipped' | 'interrupted' | 'paused' | 'cancelled' | 'outcome_uncertain' | 'failed' | 'waiting_for_review';
  parkRevision?: number;
  terminalCancellation?: WorkflowCheckpointEnvelopeV1['terminalCancellation'];
  completedWithFailures?: boolean;
  finalOutput?: WorkflowJsonValue;
  finalResult?: WorkflowFinalResultV1;
  reason?: string;
  reasonMessage?: string;
  failureCause?: ActionFailureCauseV1;
  skippedReason?: WorkflowSkippedReasonV1;
  skippedSummary?: string;
  observedAgentTurns?: number;
  /** Resolved observation fingerprint to commit into the persistent checkpoint on accepted handoff. */
  observationFingerprint?: WorkflowJsonValue;
}>;

type Frame = Omit<WorkflowScopeFrame, 'parent'> & {
  scopeRunId: string;
  conversationOwnerKey: string;
  resultContext: Readonly<{ definition: WorkflowDefinitionV1; frozenChildren: Readonly<Record<string, WorkflowDefinitionV1>>;
    /** What the whole Run was started with. A Workflow inside it gets values of its own. */
    runInputs: Readonly<Record<string, WorkflowJsonValue>>;
    triggerEventValues?: readonly WorkflowTriggerEventValueV1[]; seed?: Awaited<ReturnType<typeof prepareWorkflowExecutionSeed>> }>;
  collectedFailures: boolean;
  readsPriorOutcomes?: boolean;
  stepFailure?: WorkflowValueResolutionRuntime['stepFailure'];
  item?: Readonly<{ value: WorkflowJsonValue; index: number; position: number; count: number }>;
  iteration?: Readonly<{ index: number; position: number; count: number; stopReason: WorkflowJsonValue | null }>;
} & ({ parent: Frame; enclosingOrdinal: number } | { parent?: undefined; enclosingOrdinal?: undefined });

export class WorkflowControlBoundary extends Error {
  constructor(readonly state: 'paused' | 'cancelled' | 'waiting_for_review', readonly code?: string) {
    super(state);
  }
}

/** Exact abort reason used by the claimed Run's pushed Stop signal. */
export const WORKFLOW_CANCEL_REQUESTED_ABORT_REASON = 'workflow_cancel_requested';

class WorkflowLeafFailure extends Error {
  constructor(
    readonly state: 'interrupted' | 'cancelled' | 'outcome_uncertain' | 'failed',
    readonly code: string,
    readonly collectable = false,
    readonly resultFailureReason?: Extract<ExecutionRunResultDecodeResult, { ok: false }>['reason'],
    readonly reasonMessage?: string,
    readonly failureCause?: ActionFailureCauseV1,
  ) {
    super(code);
  }
}

const EMPTY_REVIEW_REASON = 'no_changes_in_scope';

class WorkflowFinishNoWorkTermination extends Error {
  constructor(
    readonly skippedReason: WorkflowSkippedReasonV1,
    readonly summary?: string,
  ) {
    super(skippedReason);
  }
}

class WorkflowSessionAttentionInputUnavailable extends WorkflowFinishNoWorkTermination {}

class WorkflowFailStopClosure extends WorkflowLeafFailure {
  constructor(code: string, readonly original: unknown) {
    super('interrupted', code);
  }
}

function failStopCausalReason(signal: AbortSignal | undefined): string {
  return signal?.reason instanceof WorkflowFailStopClosure
    ? signal.reason.code
    : 'container_fail_stop';
}

/**
 * This claim attempt lost its currentness (daemon shutdown, lease-heartbeat
 * loss, stale-attempt invalidation) without any cancellation authority. It
 * unwinds exactly like a crash: no leaf, container or parent fact is written
 * and no owned work is stopped, so the incumbent reclaim rejoins the durable
 * correspondence and observes whatever survived.
 */
export class WorkflowRuntimeInterruption extends Error {
  constructor() {
    super('runtime_interrupted');
  }
}

// Stop between always blocks leaves the enclosing frames open for cancel cleanup.
class WorkflowAlwaysHandoff extends WorkflowControlBoundary {
  constructor() {
    super('cancelled');
  }
}

export type WorkflowAbortClassification =
  | 'none'
  | 'cancelled'
  | 'fail_stop'
  | 'waiting_for_review'
  | 'interrupted';

/**
 * The one reading of a claim/coordinator abort. Only an authoritative or
 * persisted cancel request or a fail-stop sibling closure may stop owned
 * work or close the frontier; every other abort is
 * a runtime interruption of this attempt.
 */
export function classifyWorkflowAbort(signal: AbortSignal | undefined): WorkflowAbortClassification {
  if (!signal?.aborted) return 'none';
  const reason: unknown = signal.reason;
  if (reason instanceof WorkflowControlBoundary && reason.state === 'waiting_for_review') return 'waiting_for_review';
  if (reason === WORKFLOW_CANCEL_REQUESTED_ABORT_REASON || isAuthoritativeAutomationRunCancellation(signal)) {
    return 'cancelled';
  }
  if (reason instanceof WorkflowLeafFailure || reason instanceof WorkflowInputResolutionError) return 'fail_stop';
  return 'interrupted';
}

/** The Run ended this work, so its open questions end with it. A daemon restart only stops watching. */
export function stopsWorkflowOwnedWork(signal: AbortSignal | undefined): boolean {
  const abort = classifyWorkflowAbort(signal);
  return abort === 'cancelled' || abort === 'fail_stop';
}

export function workflowInvocationKey(params: Readonly<{
  runId: string;
  blockId: string;
  scope: WorkflowInvocationPath['scope'];
  attempt: number;
}>): string {
  const scope = params.scope.map((part) => part.kind === 'branch'
    ? `b:${part.blockId}:${part.branchId}`
    : part.kind === 'iteration' ? `i:${part.blockId}:${part.index}`
    // Workflow frames have no index; preserve their existing internal lookup representation.
    : `i:${part.blockId}:undefined`).join('|');
  return `workflow:${params.runId}:${scope}:${params.blockId}:attempt:${params.attempt}`;
}


function childFrame(parent: Frame, enclosingOrdinal: number, overrides: Partial<Pick<Frame, 'item' | 'iteration'>> = {}): Frame {
  return {
    parent,
    enclosingOrdinal,
    scopeRunId: parent.scopeRunId,
    conversationOwnerKey: parent.conversationOwnerKey,
    resultContext: parent.resultContext,
    blocks: [],
    scope: parent.scope,
    collectedFailures: false,
    ...(parent.readsPriorOutcomes ? { readsPriorOutcomes: true } : {}),
    ...(parent.stepFailure ? { stepFailure: parent.stepFailure } : {}),
    ...(overrides.item !== undefined
      ? { item: overrides.item }
      : parent.item !== undefined
        ? { item: parent.item }
        : {}),
    ...(overrides.iteration !== undefined
      ? { iteration: overrides.iteration }
      : parent.iteration !== undefined
        ? { iteration: parent.iteration }
        : {}),
  };
}

/**
 * The Session the Run belongs to, when its own process can't fetch a step's message: an encrypted guest's Session holds
 * no sign-in of theirs. This computer then puts the message into that Session as into any other existing one.
 */
type HeldOriginSession = Readonly<{ sessionId: string; machineId: string }>;

/** Frozen sidecars own runtime selection/placement; authored fields retain lexical intent. */
function prepareEffectiveLeaf(input: Readonly<{
  definition: WorkflowDefinitionV1;
  authoredDefinition: WorkflowDefinitionV1;
  executionTarget: WorkflowRunExecutionTargetV1;
  materializedLeaves: readonly WorkflowMaterializedLeafV1[];
  heldOrigin?: HeldOriginSession;
  sourceKey?: string;
  itemValue?: WorkflowJsonValue;
  inputs?: Readonly<Record<string, WorkflowJsonValue>>;
}>, step: WorkflowStep, frame?: WorkflowScopeFrame) {
  const authoredDefinition = input.authoredDefinition;
  const authoredStep = findWorkflowStepById(workflowDefinitionInvocationBlocksV1(authoredDefinition), step.id) ?? step;
  const leaf = input.materializedLeaves.find((candidate) => candidate.sourceKey === (input.sourceKey ?? '$root')
    && candidate.blockId === step.id && candidate.kind === 'step');
  if (!leaf) return undefined;
  const prepared = prepareWorkflowAcceptedStepSelectionV1({
    leaf, defaults: authoredDefinition.defaults, step: authoredStep.execution, frame, itemValue: input.itemValue, inputs: input.inputs,
  });
  return { previous: prepared.previous, loopFrame: prepared.loopFrame, select: (target?: WorkflowRunExecutionTargetV1['kind']) => {
    const selected = prepared.select(target);
    const selection = input.heldOrigin && selected.selection.conversation?.kind === 'origin_session'
      ? { ...selected.selection, conversation: { kind: 'existing_session' as const, ...input.heldOrigin } } : selected.selection;
    // Flattened defaults cannot establish explicit workspace intent. Keep every
    // frozen runtime field, while explicit inheritance stays lazy scope inheritance.
    const workspace = leaf.authoredWorkspace;
    return { selection: { ...selection, workspace },
      participant: selected.participant,
      role: selected.role,
      approvalProfileSource: leaf.approvalProfileSource,
      admittedPresetSecretBindingsV1: selected.admittedPresetSecretBindingsV1,
      initialTriggers: selected.initialTriggers,
      unavailableEngine: selected.unavailableEngine,
      executionTarget: selected.executionTarget, authoredDefinition,
      authoredStep: { ...authoredStep, execution: { ...authoredStep.execution, workspace } } };
  } };
}

async function resolveInvocationLeaf(
  input: Parameters<typeof prepareEffectiveLeaf>[0],
  step: WorkflowStep,
  frame: WorkflowScopeFrame,
  binding: WorkflowStepProducerBinding,
  execution?: WorkflowCoordinatorInvocation['execution'],
) {
  const prepared = prepareEffectiveLeaf(input, step, frame);
  if (!prepared) throw new WorkflowLeafFailure('interrupted', 'target_unavailable');
  const { previous, loopFrame } = prepared;
  if (!previous) return { leaf: prepared.select(), producerBinding: binding };
  const retained = execution?.kind === 'detached_run' || execution?.kind === 'session' || execution?.kind === 'session_ready';
  const resolved = !retained && loopFrame?.loop?.index !== 0 ? binding.resolve(previous) : undefined;
  const native = retained ? execution : (await resolved)?.execution;
  const target = native?.kind === 'detached_run' ? 'detached_run'
    : native?.kind === 'session' || native?.kind === 'session_ready' ? 'session' : undefined;
  return {
    leaf: prepared.select(target),
    producerBinding: resolved ? { ...binding, resolve: (ref: Parameters<WorkflowProducerBinding['resolve']>[0]) => ref.blockId === previous.blockId && ref.scope.kind === 'previous_iteration'
      && ref.scope.loopBlockId === previous.scope.loopBlockId ? resolved : binding.resolve(ref) } : binding,
  };
}

/**
 * Conservatively projects only a directly addressable next top-level Session
 * binding. Structural reachability remains with the coordinator; callers must
 * treat `false` as "not proven equal", never as proof that no later step can
 * use the Session.
 */
export function doesWorkflowImmediateEligibleStepTargetSession(input: Readonly<{
  definition: WorkflowDefinitionV1;
  checkpoint: WorkflowCheckpointEnvelopeV1 | null;
  executionTarget: WorkflowRunExecutionTargetV1;
  materializedLeaves: readonly WorkflowMaterializedLeafV1[];
  inputs?: Readonly<Record<string, WorkflowJsonValue>>;
  originSessionId?: string;
  sessionId: string;
}>): boolean {
  const frontier = input.checkpoint?.frontier;
  if (frontier?.paused) return false;
  const cursor = frontier?.sequenceCursor;
  const block = cursor ? input.definition.blocks.find(candidate => candidate.id === cursor.ahead[0])
    : input.definition.blocks[frontier?.nextBlockOrdinal ?? 0];
  if (!block || block.kind !== 'step' || block.onlyWhen || block.runWhen === 'failure') return false;
  const leaf = prepareEffectiveLeaf({ ...input, authoredDefinition: input.definition }, block)?.select();
  if (!leaf || leaf.executionTarget.kind !== 'session') return false;
  const conversation = leaf.selection.conversation;
  return conversation?.kind === 'origin_session' ? input.originSessionId === input.sessionId
    : conversation?.kind === 'existing_session' && conversation.sessionId === input.sessionId;
}

async function resolveWorkflowReviewVerification(
  leaf: WorkflowStep | WorkflowActionLeafV1,
  runtime: ReturnType<typeof createResolutionRuntime>,
  reviewStep?: ReturnType<typeof readWorkflowSessionReviewStep>,
  reviewRoundAdmitted?: true,
): Promise<ReviewBoundVerificationScopeV1 | undefined> {
  if (!leaf.reviewVerification) return undefined;
  const { producer, path } = leaf.reviewVerification;
  const binding = await resolveWorkflowValueReference(leaf.reviewVerification, runtime);
  if (reviewStep?.tryIt) {
    if (!reviewRoundAdmitted) throw new WorkflowInputResolutionError('invalid_reference_scope');
    const source = await runtime.resolveResultSource?.(producer, path);
    const placement = reviewStep.targetId ? readReviewTryItStepPlacementV1(leaf.id) : undefined;
    const reviewerMatches = reviewStep.targetId
      ? placement?.reviewerId === reviewStep.reviewerId && !placement.planner
        && reviewStep.tryIt.targets.length === 1 && reviewStep.tryIt.targets[0]?.targetId === reviewStep.targetId
      : leaf.id === reviewStep.reviewerId;
    if (source?.actionId !== REVIEW_PREPARE_ROUND_ACTION_ID_V1 || !isWorkflowJsonObject(source.source)
      || source.source.kind === 'test_mock' || !sameStrictJsonValue(path, ['reviewRound'])
      || !sameStrictJsonValue(binding, reviewStep.prepared.reviewRound) || !reviewerMatches) {
      throw new WorkflowInputResolutionError('invalid_reference_scope');
    }
    return { reviewId: reviewStep.prepared.reviewRound.reviewId, verify: true };
  }
  const prepared = ReviewBoundVerificationScopeV1Schema.safeParse(binding);
  if (prepared.success && prepared.data.commentIds !== undefined) {
    const source = await runtime.resolveResultSource?.(producer, path);
    if (source?.actionId !== 'review.apply' || !isWorkflowJsonObject(source.source)
      || source.source.kind === 'test_mock') throw new WorkflowInputResolutionError('invalid_reference_scope');
    return prepared.data;
  }
  const { reviewId, roundOrdinal } = ReviewRoundBindingV1Schema.parse(binding);
  return { reviewId, verify: true, ...('actionId' in leaf ? { roundOrdinal } : {}) };
}

async function readInvocationResult(
  record: WorkflowCoordinatorInvocation | undefined,
  store: WorkflowCoordinatorStore,
  frame: Frame,
  sessionContext?: Pick<WorkflowValueResolutionRuntime, 'resolveSessionContext' | 'resolveSessionContextField' | 'createSessionContextFieldResolver' | 'resolveDiscussionContext'>,
  projectLeaf?: (record: WorkflowCoordinatorInvocation) => WorkflowJsonValue | undefined,
  onSelectedProducer?: (record: WorkflowCoordinatorInvocation) => void,
): Promise<WorkflowJsonValue> {
  if (record?.lifecycle !== 'completed') throw new WorkflowInputResolutionError('missing_reference');
  const resolveWorkflowOutput = async (workflow: WorkflowCoordinatorInvocation) => {
    const invocation = await store.readInvocationBindingRow(workflow.recordId);
    if (!invocation) throw new WorkflowInputResolutionError('missing_reference');
    const structure = await resolveWorkflowInvocationStructureV1({ ...frame.resultContext, invocation,
      readInvocation: store.readInvocationBindingRow,
      keyOfInvocation: (row) => workflowInvocationKey({ runId: row.index.runId, blockId: row.progress.invocationPath.blockId,
        scope: row.progress.invocationPath.scope, attempt: Number(row.index.attempt) }),
    });
    const child = structure?.leaf.kind === 'workflow' ? frame.resultContext.frozenChildren[structure.leaf.workflowRef] : undefined;
    if (!child) throw new WorkflowInputResolutionError('missing_reference');
    if (!child.finalOutput) return null;
    const childFrame: Frame = { scopeRunId: workflow.runId, structuralKey: workflow.key,
      conversationOwnerKey: workflow.recordId, resultContext: frame.resultContext, blocks: workflowDefinitionInvocationBlocksV1(child),
      scope: [...workflow.path.scope, { kind: 'workflow', blockId: workflow.blockId }],
      collectedFailures: false };
    const childInputs = workflow.container?.kind === 'body' ? workflow.container.frameInputs ?? {} : {};
    // A selected Workflow forwards its own output. A Workflow merely included in a
    // Group or loop result does not select a report on behalf of that container.
    return await resolveWorkflowValueReference(child.finalOutput, createResolutionRuntime(
      childInputs, childFrame, store, sessionContext, workflow === record ? onSelectedProducer : undefined,
    ));
  };
  // The cached value does not retain the Action address of a forwarded final report.
  if (onSelectedProducer && record.blockKind === 'workflow' && record.result !== undefined) {
    return await resolveWorkflowOutput(record);
  }
  const result = projectLeaf || (onSelectedProducer && record.blockKind === 'workflow')
    ? await materializeWorkflowContainerResult(record, store, resolveWorkflowOutput, projectLeaf)
    : (record.result !== undefined ? record.result : await store.readContainerResult(record, resolveWorkflowOutput));
  if (result === undefined) throw new WorkflowInputResolutionError('missing_reference');
  return result;
}

async function readWorkflowEvaluatorAnswer(
  evaluator: WorkflowStep | WorkflowActionLeafV1,
  record: WorkflowCoordinatorInvocation | undefined,
  store: WorkflowCoordinatorStore,
  frame: Frame,
  sessionContext: Parameters<typeof readInvocationResult>[3],
): Promise<WorkflowJsonValue | undefined> {
  if (record?.lifecycle === 'skipped'
    || (record?.lifecycle === 'failed' && evaluator.onFailure?.then === 'continue')) return undefined;
  const stored = await readInvocationResult(record, store, frame, sessionContext);
  return evaluator.kind === 'step' ? readWorkflowStepResult(evaluator, stored).value : stored;
}

async function readInvocationResultPath(
  record: WorkflowCoordinatorInvocation | undefined,
  path: readonly (string | number)[],
  store: WorkflowCoordinatorStore,
  frame: Frame,
  sessionContext?: Pick<WorkflowValueResolutionRuntime, 'resolveSessionContext' | 'resolveSessionContextField' | 'createSessionContextFieldResolver' | 'resolveDiscussionContext'>,
  missingPathCode?: Parameters<typeof selectWorkflowResultPath>[2],
  authoredProducer?: Parameters<typeof resolveWorkflowResultPathTarget>[0],
  onSelectedProducer?: (record: WorkflowCoordinatorInvocation) => void,
): Promise<WorkflowJsonValue> {
  if (record) onSelectedProducer?.(record);
  if (frame.readsPriorOutcomes && record?.lifecycle === 'cancelled'
    && record.result !== undefined && record.execution?.kind === 'action'
    && (WorkflowDataCreationResultSchema.safeParse(record.execution.output).success
      || isWorkflowJsonObject(record.execution.output) && readRunDatabaseStartOutput(record.execution.output))) {
    return selectWorkflowResultPath(record.result, path, missingPathCode);
  }
  if (record?.lifecycle !== 'completed') {
    // An end handler can consume a result that its setup Group committed before stopping.
    const [memberId, ...memberPath] = path;
    if (frame.readsPriorOutcomes && record?.blockKind === 'group' && typeof memberId === 'string') {
      for (const index of await store.listCurrentMembers(record.key, true)) {
        const member = await store.readByLogicalInvocation(index.id);
        if (member?.blockId === memberId) {
          return await readInvocationResultPath(member, memberPath, store, frame, sessionContext, missingPathCode);
        }
      }
    }
    throw new WorkflowInputResolutionError('missing_reference');
  }
  if (record.container?.kind === 'loop' && path[0] === 'outcome') {
    const outcome = record.container.closing?.outcome;
    if (!outcome) throw new WorkflowInputResolutionError('missing_reference');
    return selectWorkflowResultPath(outcome, path.slice(1), missingPathCode);
  }
  if (path.includes(WORKFLOW_READING_RESULT_FIELD_V1)) {
    if (!authoredProducer) {
      // A reopened loop source carries its exact record and path, without a lexical producer.
      const invocation = await store.readInvocationBindingRow(record.recordId);
      authoredProducer = invocation && (await resolveWorkflowInvocationStructureV1({
        ...frame.resultContext, invocation, includeStructuralFrames: true,
        readInvocation: store.readInvocationBindingRow,
        keyOfInvocation: (row) => workflowInvocationKey({ runId: row.index.runId, blockId: row.progress.invocationPath.blockId,
          scope: row.progress.invocationPath.scope, attempt: Number(row.index.attempt) }),
      }))?.leaf;
    }
    const target = resolveWorkflowResultPathTarget(authoredProducer, path);
    if (target && path[target.pathIndex] === WORKFLOW_READING_RESULT_FIELD_V1 && declaresWorkflowReadingReportV1(target.block)) {
      if (target.pathIndex === 0) {
        const reading = record.reading;
        if (!isWorkflowJsonObject(reading)) throw new WorkflowInputResolutionError('missing_reference');
        return selectWorkflowResultPath(reading, path.slice(1), missingPathCode);
      }
      const result = await readInvocationResult(record, store, frame, sessionContext, (member) => {
        if (member.blockId !== target.block.id) return member.result;
        const reading = member.reading;
        const { [WORKFLOW_READING_RESULT_FIELD_V1]: _authoredReport, ...ordinary } =
          isWorkflowJsonObject(member.result) ? member.result : {};
        return isWorkflowJsonObject(reading) ? { ...ordinary, [WORKFLOW_READING_RESULT_FIELD_V1]: reading } : ordinary;
      }, onSelectedProducer);
      return selectWorkflowResultPath(result, path, missingPathCode);
    }
  }
  if (onSelectedProducer && record.result === undefined && record.containerResult
    && (record.blockKind === 'if' || record.blockKind === 'group') && typeof path[0] === 'string') {
    // A final result that selects a member uses that member's producer address.
    const [memberId, ...memberPath] = path;
    for (const index of await store.listCurrentMembers(record.key, true)) {
      const member = await store.readByLogicalInvocation(index.id);
      if (member?.blockId === memberId && member.lifecycle === 'completed') {
        return await readInvocationResultPath(member, memberPath, store, frame, sessionContext, missingPathCode, undefined, onSelectedProducer);
      }
    }
  }
  return selectWorkflowResultPath(
    await readInvocationResult(record, store, frame, sessionContext, undefined, onSelectedProducer), path, missingPathCode,
  );
}

async function readWorkflowListChangeItems(
  condition: WorkflowListChangeConditionV1,
  binding: WorkflowProducerBinding,
  context: ExecutionContext,
): Promise<readonly AccountNoticeListItemV1[]> {
  const source = await binding.resolve(condition.producer);
  if (!source || source.execution?.kind !== 'action' || source.execution.actionId !== DISCUSSION_READ_ACTION_ID_V1) {
    throw new WorkflowInputResolutionError('invalid_condition');
  }
  const { actionId, input, listReading: current } = source.execution;
  if (!current) throw new WorkflowInputResolutionError('invalid_condition');
  const prior = (await context.holds.track(() => context.deps.readPriorWorkflowActionLook?.(source.blockId, actionId, input)))?.listReading;
  if (!prior) return [];
  const comparison = compareWorkflowListReadingsV1(prior, current);
  if (comparison.kind !== 'compared') return [];
  const rows = condition.change === 'new' ? comparison.newRows : condition.change === 'gone' ? comparison.goneRows : comparison.newUnansweredRows;
  const discussion = current.source.discussion;
  return rows.map(row => ({ ...row, open: DiscussionMessageRefV1Schema.parse({ kind: 'discussion', discussion, messageId: row.id }) }));
}

function projectDiscussionListResult(
  actionId: string,
  value: WorkflowJsonValue | undefined,
  invocation: WorkflowAddressedListReadingV1['source']['invocation'],
): { result: WorkflowJsonValue | undefined; listReading?: WorkflowAddressedListReadingV1 } {
  if (actionId !== DISCUSSION_READ_ACTION_ID_V1) return { result: value };
  const parsed = DiscussionReadResultV1Schema.safeParse(value);
  if (!parsed.success || !parsed.data.askedRequests) return { result: value };
  const { askedRequests, ...result } = parsed.data;
  return { result, listReading: WorkflowAddressedListReadingV1Schema.parse({
    reading: askedRequests,
    source: { kind: 'discussion', invocation, discussion: { serverId: result.serverId, discussionId: result.discussionId } },
  }) };
}

async function resolveCompletedProducerSession(binding: WorkflowProducerBinding, producer: WorkflowAuthoredProducerRef) {
  const row = await binding.resolve(producer);
  const sessionId = row && readStepWorkSessionId(row);
  return row && sessionId !== undefined ? { row, sessionId } : undefined;
}

async function resolveWorkflowTaskStart(
  binding: WorkflowStepProducerBinding,
  producer: WorkflowAuthoredProducerRef,
  frame: Frame,
  context: Pick<ExecutionContext, 'origin' | 'deps'>,
): Promise<InternalTaskStartAdmissionV1 | undefined> {
  const { row, block } = await binding.resolveWithBlock(producer);
  if (!row || row.lifecycle !== 'completed' || row.review) return undefined;
  const seed = frame.resultContext.seed;
  const seeded = seed?.isSeeded(row.recordId) ? seed : undefined;
  const replay = seeded?.kind === 'replay';
  const executed = row.execution?.kind === 'action' && isWorkflowJsonObject(row.execution.input)
    ? { actionId: row.execution.actionId, input: row.execution.input } : undefined;
  // Replay projects the output of the same authored Action occurrence without the execution input.
  const action = seeded
    ? replay && !seeded.isMock(row.recordId) && row.blockKind === 'action'
      && block && 'kind' in block && block.kind === 'action' ? block : undefined
    : executed;
  if (!action) return undefined;
  const requester = replay ? context.deps.requesterWorkAttributionV1
    ?? readWorkflowOriginRequester(context.origin)?.requester ?? context.origin?.authenticatedStarterV1?.requester
    : undefined;
  const replayAccountId = requester?.accountId ?? context.deps.browserAccountId;
  // Replay facts come from the requester's Home-bound run storage.
  const forRequester = (admission: InternalTaskStartAdmissionV1 | undefined) =>
    !replay || admission?.scope.accountId === replayAccountId ? admission : undefined;
  if (action.actionId === INTERNAL_TASK_READ_ACTION_ID_V1 && (replay || action.input?.start !== undefined)) {
    const result = InternalTaskReadOutputSchema.safeParse(row.result);
    return result.success && result.data.status === 'applied' ? forRequester(result.data.start) : undefined;
  }
  const item = frame.item;
  if (action.actionId === INTERNAL_TASK_LIST_ACTION_ID_V1 && (replay || action.input?.includeStartAdmissions === true)
    && item && isWorkflowJsonObject(item.value) && isWorkflowJsonObject(row.result) && row.result.status === 'ok'
    && Array.isArray(row.result.todos) && isWorkflowJsonObject(row.result.descendantsOf)) {
    const listed = row.result.todos[item.index];
    if (!isWorkflowJsonObject(listed) || listed.id !== item.value.id || listed.version !== item.value.version) return undefined;
    const admitted = InternalTaskStartAdmissionV1Schema.safeParse(listed.start);
    if (admitted.success && admitted.data.task.ownerAccountId === row.result.descendantsOf.ownerAccountId
      && admitted.data.task.taskId === listed.id && admitted.data.version === listed.version) return forRequester(admitted.data);
  }
  return undefined;
}

function projectWorkflowComparisonOperand(
  value: WorkflowJsonValue,
  block: WorkflowBlock | undefined,
  path: readonly (string | number)[],
): WorkflowJsonValue {
  if (!block) return value;
  const decision = block.kind === 'step' ? resolveWorkflowStepResultContractV1(block).kind === 'decision'
    : block.kind === 'wait' ? block.result?.kind === 'decision' : workflowCodeDecisionOutput(block) !== undefined;
  return decision && sameStrictJsonValue(path, workflowBlockResultValuePath(block))
    ? projectComparedResultValue(value) : value;
}

function createResolutionRuntime(
  inputs: Readonly<Record<string, WorkflowJsonValue>>,
  frame: Frame,
  store: WorkflowCoordinatorStore,
  sessionContext?: Pick<WorkflowValueResolutionRuntime, 'resolveSessionContext' | 'resolveSessionContextField' | 'createSessionContextFieldResolver' | 'resolveDiscussionContext'>,
  onSelectedProducer?: (record: WorkflowCoordinatorInvocation) => void,
  serverId?: string,
  automationCause?: AutomationRunCause,
): WorkflowValueResolutionRuntime & { producerBinding: WorkflowStepProducerBinding } {
  const seed = frame.resultContext.seed;
  store = seed?.results ?? store;
  const runId = frame.scopeRunId;
  const binding = createWorkflowProducerBinding({ runId, frame, store,
    ...(seed?.kind === 'test_step' ? { readLoopMock: seed.readMock } : {}),
    resolveIndex: reference => resolveWorkflowValueReference(reference, runtime) });
  const requireResultProducer = (record: WorkflowCoordinatorInvocation | undefined) => {
    if (record?.lifecycle === 'skipped' || (frame.readsPriorOutcomes && !record)) {
      throw new WorkflowInputResolutionError('referenced_step_did_not_run');
    }
    return record;
  };
  const readResultProducer = async (producer: WorkflowAuthoredProducerRef) => requireResultProducer(await binding.resolve(producer));
  const readBranchMock = (producer: WorkflowAuthoredProducerRef, path: readonly (string | number)[]) =>
    seed?.kind === 'test_step' ? binding.resolveBranchMock(producer, path) : undefined;

  const resultOf = async (record: WorkflowCoordinatorInvocation | undefined) => await readInvocationResult(record, store, frame, sessionContext);
  const provenanceOf = (row: WorkflowCoordinatorInvocation): Record<string, WorkflowJsonValue> => frame.resultContext.seed?.isMock(row.recordId)
    ? { kind: 'test_mock' as const }
    : { runId: row.runId, invocation: { recordId: row.recordId }, readAction: 'workflow.run.invocations.get' };
  const runtime: WorkflowValueResolutionRuntime = captureWorkflowDiscussionContext({
    inputs,
    triggerEventValues: frame.resultContext.triggerEventValues,
    ...(frame.stepFailure ? { stepFailure: frame.stepFailure } : {}),
    ...sessionContext,
    ...(frame.item ? { item: frame.item } : {}),
    ...(frame.iteration ? { iteration: frame.iteration } : {}),
    resolveResult: async (producer) => await resultOf(await readResultProducer(producer)),
    resolveProducerSession: async reference => {
      if (!reference.optional && serverId === undefined) throw new WorkflowInputResolutionError('target_unavailable');
      const session = await resolveCompletedProducerSession(binding, reference.producer);
      const seeded = session && seed?.isSeeded(session.row.recordId);
      if (reference.optional && (!session || seeded)) throw new WorkflowInputResolutionError('missing_reference');
      if (!session) throw new WorkflowInputResolutionError('target_unavailable');
      if (seeded) throw new WorkflowExecutionSeedError('workflow_seed_custody_unavailable');
      return reference.field === 'sessionId' ? session.sessionId : { serverId: serverId!, sessionId: session.sessionId };
    },
    resolveProducerGoalRevision: async (producer) => {
      const row = await readResultProducer(producer);
      if (row?.lifecycle !== 'completed') throw new WorkflowInputResolutionError('invalid_reference_scope');
      return row.judgedGoalRevision === undefined ? readWorkflowJudgedGoalRevisionV1(row.input?.input) : row.judgedGoalRevision;
    },
    resolveResultSource: async (producer, path) => {
      const record = (await readBranchMock(producer, path))?.row ?? await readResultProducer(producer);
      if (!record) throw new WorkflowInputResolutionError('missing_reference');
      const sourceOf = (row: WorkflowCoordinatorInvocation, displayName: string) => ({
        author: { kind: 'agent_session' as const,
          ...(row.execution?.kind === 'session' ? { sessionId: row.execution.sessionId } : {}), displayName },
        source: { ...provenanceOf(row),
          ...(row.replyOutcome ? { reply: StrictJsonValueSchema.parse(row.replyOutcome) } : {}) },
        ...(row.blockKind === 'action' && row.execution?.kind === 'action' ? { actionId: row.execution.actionId } : {}),
      });
      const entries: (Omit<ReturnType<typeof sourceOf>, 'source'> & { source: WorkflowJsonValue; value: WorkflowJsonValue })[] = [];
      if (path.length === 0 && (record.container || record.frame)) {
        const pending = [record];
        while (pending.length) {
          const row = pending.pop()!;
          if (row.blockKind === 'step' || row.blockKind === 'action' || row.blockKind === 'wait' || row.blockKind === 'code') {
            const producerSource = sourceOf(row, row.blockId);
            entries.push({ ...producerSource, value: row.result ?? null,
              source: { ...producerSource.source, status: row.lifecycle, ...(row.reason ? { reason: row.reason } : {}) } });
          } else {
            const children = await store.listCurrentMembers(row.key, true);
            const members = await Promise.all(children.map(child => store.readByLogicalInvocation(child.id)));
            if (members.some(member => !member)) throw new WorkflowInputResolutionError('missing_reference');
            pending.push(...members.filter((member): member is WorkflowCoordinatorInvocation => member !== undefined).reverse());
          }
        }
      }
      return { ...sourceOf(record, `Workflow result: ${producer.blockId}`), ...(entries.length ? { entries } : {}) };
    },
    resolveResultPath: async (producer, path, missingPathCode, projection) => {
      const mock = await readBranchMock(producer, path);
      if (mock) {
        const value = await readInvocationResultPath(mock.row, mock.path, store, frame, sessionContext, missingPathCode, mock.block, onSelectedProducer);
        return projection === 'comparison' ? projectWorkflowComparisonOperand(value, mock.block, mock.path) : value;
      }
      const needsBlock = projection === 'comparison' || path.includes(WORKFLOW_READING_RESULT_FIELD_V1);
      const { row, block } = needsBlock ? await binding.resolveWithBlock(producer)
        : { row: await binding.resolve(producer), block: undefined };
      // Replay borrows the result, while an optional conversation belongs to the producing Run.
      if (projection === 'local_session_context' && row && seed?.kind === 'replay' && seed.isSeeded(row.recordId)) {
        throw new WorkflowInputResolutionError('missing_reference');
      }
      if (automationCause && missingPathCode === undefined && path[0] === 'triggeringPendingRequest'
        && row?.lifecycle === 'completed' && row.runId === runId && !seed?.isSeeded(row.recordId)
        && row.execution?.kind === 'action' && row.execution.actionId === SESSION_STATUS_GET_ACTION_ID_V1) {
        const cause = readSessionAttentionRunCauseV1(automationCause);
        const selector = row.execution.input.pendingRequest;
        if (cause && !(isWorkflowJsonObject(selector) && selector.readQuestionCreatedAt === true)) {
          const status = readWorkflowSessionAttentionSource(row.result, cause);
          const unavailable = status && readWorkflowSessionAttentionUnavailable(status);
          if (unavailable) throw new WorkflowSessionAttentionInputUnavailable(unavailable.reason, unavailable.summary);
        }
      }
      const value = await readInvocationResultPath(
        requireResultProducer(row), path, store, frame, sessionContext, missingPathCode, block, onSelectedProducer,
      );
      if (projection !== 'comparison') return value;
      const target = resolveWorkflowResultPathTarget(block, path);
      return target ? projectWorkflowComparisonOperand(value, target.block, path.slice(target.pathIndex)) : value;
    },
    resolveWorkspace: async (producer) => {
      const record = await binding.resolve(producer);
      const workspace = readWorkflowWorkspaceReferenceDescriptorV1(record);
      if (record && frame.resultContext.seed?.isSeeded(record.recordId)) throw new WorkflowExecutionSeedError('workflow_seed_custody_unavailable');
      if (!workspace) throw new WorkflowInputResolutionError('missing_reference');
      return workspace;
    },
    resolveLoopTrailingCount: async (reference) => {
      const levels: WorkflowScopeFrame[] = [];
      for (let level: WorkflowScopeFrame | undefined = frame; level; level = level.parent) levels.unshift(level);
      const selected = selectWorkflowLoopTrailingScope(levels, reference.producer.scope);
      if (!selected) throw new WorkflowInputResolutionError('invalid_reference_scope');
      const loopFrame = levels[selected.levelIndex]!;
      const loop = loopFrame.loop!;
      const authoredProducer = findWorkflowResultPathProducer(loopFrame.blocks, reference.producer.blockId);
      const target = resolveWorkflowResultPathTarget(authoredProducer, reference.path);
      const valuePath = target ? reference.path.slice(target.pathIndex) : undefined;
      let count = 0;
      const firstIndex = loop.index - (selected.previous ? 1 : 0);
      for (let index = firstIndex; index >= 0; index -= 1) {
        const address = { blockId: reference.producer.blockId,
          scope: [...loopFrame.parent!.scope, { kind: 'iteration' as const, blockId: loop.blockId, index }] };
        const branchLeaf = seed?.kind === 'test_step' ? resolveWorkflowBranchLeafOccurrence(loopFrame.blocks, address, reference.path) : undefined;
        const mock = seed?.kind === 'test_step' ? seed.readMock(branchLeaf?.occurrencePath ?? address) : undefined;
        const body = mock !== undefined || index === loop.index ? loopFrame
          : await readWorkflowLoopBodyFrame({ runId, store, frame: loopFrame, index });
        if (!body) break;
        const record = mock ?? await resolveWorkflowProducerInFrame({ runId, store, frame: body, blockId: reference.producer.blockId });
        try {
          const value = mock && branchLeaf
            ? await readInvocationResultPath(mock, reference.path.slice(branchLeaf.pathIndex), store, frame, sessionContext, undefined, branchLeaf.block)
            : await readInvocationResultPath(record, reference.path, store, frame, sessionContext, undefined, authoredProducer);
          const projected = target && valuePath ? projectWorkflowComparisonOperand(value, target.block, valuePath) : value;
          if (!sameStrictJsonValue(projected, reference.equals)) break;
          count += 1;
        } catch (error) {
          if (error instanceof WorkflowInputResolutionError && (error.code === 'missing_reference' || error.code === 'invalid_reference_scope')) break;
          throw error;
        }
      }
      return count;
    },
  });
  return { ...runtime, producerBinding: binding };
}

async function resolveLoopSourceSelection(
  reference: WorkflowValueReference,
  frame: Frame,
  context: ExecutionContext,
): Promise<WorkflowLoopSourceSelectionV1> {
  if (reference.kind === 'literal' || reference.kind === 'input') {
    return { kind: 'definition', reference };
  }
  if (reference.kind !== 'result') {
    const value = await resolveWorkflowValueReference(reference, createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext));
    return { kind: 'definition', reference: { kind: 'literal', value } };
  }
  const record = await createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext)
    .producerBinding.resolve(reference.producer);
  if (!record) throw new WorkflowInputResolutionError('missing_reference');
  if (frame.resultContext.seed?.isSeeded(record.recordId)) {
    const value = await resolveWorkflowValueReference(reference, createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext));
    return { kind: 'definition', reference: { kind: 'literal', value } };
  }
  return { kind: 'result', recordId: record.recordId, path: reference.path };
}

async function resolveSelectedLoopSource(
  selection: WorkflowLoopSourceSelectionV1,
  frame: Frame,
  context: ExecutionContext,
): Promise<WorkflowJsonValue> {
  const runtime = createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext);
  if (selection.kind === 'definition') {
    return await resolveWorkflowValueReference(selection.reference, runtime);
  }
  const store = frame.resultContext.seed?.results ?? context.deps.store;
  return await readInvocationResultPath(await store.readByLogicalInvocation(selection.recordId), selection.path, store, frame, context.deps.sessionContext);
}

/** A freed slot passes straight to the next queued branch, so every holder releases exactly once. */
class OptionalSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  constructor(private readonly maximum: number | undefined) {}
  private reservedKey: string | undefined;
  reserve(key: string): void {
    this.reservedKey = key;
    this.active += 1;
  }
  releaseReservation(): void {
    if (this.reservedKey === undefined) return;
    this.reservedKey = undefined;
    this.release();
  }
  async run<T>(operation: () => Promise<T>, options: Readonly<{
    onWaiting?: () => Promise<void>;
    signal?: AbortSignal;
    key?: string;
    assertOpen?: () => void;
  }> = {}): Promise<T> {
    const { onWaiting, signal, key, assertOpen } = options;
    if (key !== undefined && key === this.reservedKey) {
      this.reservedKey = undefined;
    } else if (this.maximum !== undefined && this.active >= this.maximum) {
      if (signal) assertOpen?.();
      const turn = Promise.withResolvers<void>();
      const cancelled = Promise.withResolvers<void>();
      const onAbort = () => cancelled.resolve();
      const wake = () => turn.resolve();
      this.waiters.push(wake);
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const waitingWrite = onWaiting?.();
        await Promise.race([Promise.all([waitingWrite, turn.promise]), cancelled.promise]);
        // Cancellation must close the waiting occurrence after its intent is durable.
        await waitingWrite;
        assertOpen?.();
      } catch (error) {
        const queued = this.waiters.indexOf(wake);
        if (queued >= 0) this.waiters.splice(queued, 1);
        else this.release();
        throw error;
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    } else {
      this.active += 1;
    }
    try {
      assertOpen?.();
      return await operation();
    } finally {
      this.release();
    }
  }
  private release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.active -= 1;
  }
}

type WorkflowAdmissionGateEntry = {
  tail: Promise<{ error: unknown } | undefined>;
  reservation?: { recordId: string; release: (failure?: { error: unknown }) => void };
};

class KeyedAdmissionGate {
  private readonly tails = new Map<string, WorkflowAdmissionGateEntry>();
  async reserve(key: string, recordId: string): Promise<void> {
    if (this.tails.has(key)) throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
    const release = await this.acquire(key);
    this.tails.get(key)!.reservation = { recordId, release };
  }
  closeUnclaimedReservations(error: unknown): void {
    for (const entry of this.tails.values()) entry.reservation?.release({ error });
  }
  async acquire(key: string, recordId?: string): Promise<(failure?: { error: unknown }) => void> {
    const entry: WorkflowAdmissionGateEntry = this.tails.get(key) ?? { tail: Promise.resolve(undefined) };
    if (entry.reservation && entry.reservation.recordId === recordId) {
      const release = entry.reservation.release;
      delete entry.reservation;
      return release;
    }
    const previous = entry.tail;
    let releaseCurrent!: (failure?: { error: unknown }) => void;
    const current = new Promise<{ error: unknown } | undefined>((resolve) => { releaseCurrent = resolve; });
    const tail = previous.then((failure) => failure ?? current);
    entry.tail = tail;
    this.tails.set(key, entry);
    const previousFailure = await previous;
    if (previousFailure) {
      releaseCurrent(previousFailure);
      throw previousFailure.error;
    }
    let released = false;
    return (failure) => {
      if (released) return;
      released = true;
      releaseCurrent(failure);
      if (!failure && entry.tail === tail) this.tails.delete(key);
    };
  }
}

function withAbortSignal(context: ExecutionContext, signal: AbortSignal): ExecutionContext {
  if (!context.signal) return { ...context, signal };
  return { ...context, signal: AbortSignal.any([context.signal, signal]) };
}

function hasDefinitiveFailedSessionStartup(execution: WorkflowProgressEnvelopeV1['execution'], unattended: boolean): boolean {
  const failed = readFailedWorkflowSessionStartup(execution);
  if (!failed) return false;
  const refusal = readWorkflowSessionStartupError(failed);
  // A Home read or empty pool can be repaired before the person retries.
  return refusal.code !== 'project_requester_home_unavailable' && (unattended || !isWorkflowEmptyPoolStartupFailure(refusal));
}

function isAdmittedReachRefusal(record: WorkflowCoordinatorInvocation): boolean {
  return record.reason === RPC_ERROR_CODES.MACHINE_REACH_DENIED || record.failureCause?.errorCode === RPC_ERROR_CODES.MACHINE_REACH_DENIED;
}

export function isUnattendedWorkflowRun(automationCause: AutomationRunCause | undefined): boolean {
  return automationCause !== undefined && automationCause.kind !== 'manual';
}

function isWorkflowPersonStopHold(error: unknown): error is WorkflowLeafFailure {
  return error instanceof WorkflowLeafFailure && error.state === 'interrupted'
    && error.code === WORKFLOW_STEP_STOPPED_BY_PERSON && !error.collectable;
}

function persistedFailure(record: WorkflowCoordinatorInvocation, automationCause?: AutomationRunCause): WorkflowLeafFailure | undefined {
  const code = record.reason ?? record.lifecycle;
  switch (record.lifecycle) {
    case 'cancelled':
      if (code.startsWith('container_fail_stop')) {
        return new WorkflowLeafFailure('interrupted', code);
      }
      return new WorkflowLeafFailure('cancelled', code);
    case 'cancel_requested':
      return new WorkflowLeafFailure('interrupted', code);
    case 'needs_attention':
      return record.blockKind === 'step' && code === WORKFLOW_STEP_STOPPED_BY_PERSON
        ? new WorkflowLeafFailure('interrupted', code) : undefined;
    case 'outcome_uncertain': {
      // Exact native operation correspondence remains observable. Scalar lost
      // acknowledgements and partially unknown Run launches do not prove it.
      const recoverable = record.blockKind === 'action'
        ? record.execution?.kind === 'action' && Boolean(record.execution.awaitedOperations?.length)
        : record.execution !== undefined;
      return new WorkflowLeafFailure(recoverable ? 'interrupted' : 'outcome_uncertain', code);
    }
    case 'failed': {
      if (record.blockKind === 'step' && code === WORKFLOW_STEP_STOPPED_WITH_DAEMON) {
        return new WorkflowLeafFailure('interrupted', code);
      }
      if (record.blockKind === 'group' || record.blockKind === 'if' || record.blockKind === 'loop'
        || record.blockKind === 'parallel' || record.blockKind === 'workflow') {
        // Structural frames already settle the authored failure policy. A
        // retryable interruption stays in needs_attention.
        return new WorkflowLeafFailure('failed', code, true, undefined, record.reasonMessage, record.failureCause);
      }
      if (record.execution?.kind === 'action') {
        const action = ActionIdSchema.safeParse(record.execution.actionId);
        const completion = action.success ? getActionSpec(action.data).completion : undefined;
        if (completion?.awaits === 'action_operations'
          && completion.terminalFailure?.({ errorCode: code, details: record.result })) {
          return new WorkflowLeafFailure('failed', code, true, undefined, record.reasonMessage, record.failureCause);
        }
      }
      const savedItemFailure = code === SAVED_CONTENT_AUTHORSHIP_REQUIRED ? record.failureCause : undefined;
      const savedItemMessage = savedItemFailure === undefined ? undefined : record.reasonMessage;
      // Before-Action checks settle one admitted observation. Ordinary Workflows
      // retain the failed invocation for a person's explicit recovery instead.
      if (automationCause?.kind === 'trigger' && automationCause.triggerKind === 'action'
        && automationCause.evidence.phase === 'before') {
        return new WorkflowLeafFailure('failed', code, true, undefined, savedItemMessage, savedItemFailure);
      }
      // A scheduled database refusal proves the provider was never invoked.
      if (code === PAID_AUTOMATIC_WORK_REQUIRES_PERSON || code === 'referenced_step_did_not_run' || code === 'workflow_input_too_large'
        || isPreparedBrowserFailure(code)
        || code === WORKFLOW_BROWSER_CHECK_NOT_MET
        || (record.blockKind === 'action' && code === 'code_step_timeout')) {
        return new WorkflowLeafFailure('failed', code, true, undefined, record.reasonMessage);
      }
      if (code === 'invalid_reference_scope' || code === 'missing_reference'
        || (record.blockKind === 'wait' && code === 'invalid_input')) {
        return new WorkflowLeafFailure('failed', code);
      }
      if (record.execution?.kind === 'action' && record.execution.actionId === REVIEW_SETTLE_ROUND_ACTION_ID_V1) {
        // The Review round is settled. A parent waiting on the child needs its terminal refusal.
        return new WorkflowLeafFailure('failed', code, true);
      }
      if (code === WORKFLOW_STEP_PREPARATION_FAILED) {
        return new WorkflowLeafFailure('failed', code, true);
      }
      if (record.blockKind === 'step' && record.failureCause?.phase === 'requester.settings'
        && record.failureCause.nativeErrorReason === REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1) {
        // This Run keeps its admitted settings custody. A different computer requires a new start.
        return new WorkflowLeafFailure('failed', code, true);
      }
      if (isAdmittedReachRefusal(record) || (code === 'credential_scope_denied'
        && record.failureCause?.phase === 'home.authorization.effect_family'
        && 'nativeErrorReason' in record.failureCause && record.failureCause.nativeErrorReason === 'target_not_granted')) {
        // The Run's admitted Machine reach and token grant are frozen for this Run.
        return new WorkflowLeafFailure('failed', code, true);
      }
      const execution = record.execution;
      const agentExecution = execution?.kind === 'detached_run' || execution?.kind === 'session'
        || (execution?.kind === 'action' && execution.actionId === REVIEW_START_ACTION_ID_V1);
      const unattended = isUnattendedWorkflowRun(automationCause);
      if (unattended && (code === 'approval_rejected'
        // The Agent has ended and nobody is there to retry it. A Home read refusal settles only this attempt.
        || (agentExecution && isWorkflowAgentFailureTerminal(code))
        || (record.blockKind === 'code' && isWorkflowCodeFailureSettledV1(code, record.failureCause))
        || (code === 'approval_unavailable' && record.blockKind === 'step' && record.execution?.kind === 'action'
          && record.execution.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1))) {
        // Settle definitive failures when nobody is there to retry, so the trigger can run again.
        return new WorkflowLeafFailure('failed', code, true);
      }
      // A persisted definitive leaf failure remains collectable after process
      // reconstruction. The authored parent policy decides whether that fact
      // is collected or fail-stops; the leaf row does not encode that policy.
      const state = record.blockKind === 'step'
        && (code === 'workflow_startup_owner_absent' || code === 'workflow_startup_discovery_unavailable'
          || hasDefinitiveFailedSessionStartup(record.execution, unattended))
        ? 'failed' : 'interrupted';
      return new WorkflowLeafFailure(state, code, true, undefined, savedItemMessage, savedItemFailure);
    }
    default:
      return undefined;
  }
}

function createWorkflowFinalResult(
  step: WorkflowStep | undefined,
  value: WorkflowJsonValue,
  producer: Pick<WorkflowCoordinatorInvocation, 'runId' | 'recordId'>,
  runId: string,
  settledReport?: Pick<WorkflowFinalResultV1, 'result' | 'report'>,
): WorkflowFinalResultV1 {
  const kind = step?.result.kind ?? 'json';
  const readResult = (): WorkflowFinalResultV1['result'] => {
    if (kind === 'json') return { kind, value };
    if (typeof value !== 'string') throw new WorkflowInputResolutionError('invalid_reference_scope');
    return { kind, value };
  };
  return {
    kind: 'happier.workflow-final-result.v1',
    result: settledReport?.result ?? readResult(),
    ...(settledReport?.report ? { report: settledReport.report } : {}),
    producerInvocation: { recordId: producer.recordId },
    ...(producer.runId === runId ? {} : { producerRunId: producer.runId }),
  };
}

function holdReadiness(row: WorkflowCoordinatorInvocation) {
  return classifyWorkflowHoldV1({ isCurrent: row.lifecycle !== 'superseded', lifecycle: row.lifecycle, progress: { review: row.review } });
}

/** A hold that reads completed goes on only with the person's kept decision; the Home can't reopen the row, so the Run stops. */
function requireHoldAnswer(row: WorkflowCoordinatorInvocation): void {
  if (row.lifecycle === 'completed' && !isWorkflowHoldAnsweredV1(row.review)) {
    throw new WorkflowLeafFailure('failed', 'content_unavailable');
  }
}

const FALSE_CONDITION_SKIP_REASONS = ['condition_false', 'run_when_false'] as const;

/** A step that reads skipped is passed over only with the reason this Run kept for it. */
function requireSkipReason(row: WorkflowCoordinatorInvocation): void {
  if (!FALSE_CONDITION_SKIP_REASONS.some(reason => reason === row.reason)
    && !workflowWaitDateSettlementReasonV1(row.lifecycle, row.wait)) {
    throw new WorkflowLeafFailure('failed', 'content_unavailable');
  }
}

/** Dependency calls and exact held-row reads share this run-local quiescence owner. */
class WorkflowReviewHolds {
  readonly controller = new AbortController();
  readonly waiters = new Map<string, { resolve: (row: WorkflowCoordinatorInvocation) => void; reject: (error: unknown) => void }>();
  confirm?: () => ReturnType<WorkflowCoordinatorStore['confirmReviewHolds']>;
  parkRevision?: number;
  private inFlight = 0;
  private scheduled?: ReturnType<typeof setImmediate>;
  private refreshing?: Promise<void>;
  private closed = false;
  constructor(readonly runId: string, private readonly onActivityChanged: () => void) {}

  get retainsMaterialWork(): boolean {
    // This owner retains materialization, in-flight leaves and exact review
    // holds together until run() releases them. A persisted parked row alone
    // is not live coordinator custody.
    return !this.closed;
  }

  async track<T>(operation: () => T | Promise<T>): Promise<T> {
    this.inFlight += 1;
    try { return await operation(); }
    finally { this.inFlight -= 1; this.schedule(); }
  }

  private schedule(): void {
    if (this.closed || this.parkRevision !== undefined || this.scheduled || this.refreshing
      || this.inFlight !== 0 || this.waiters.size === 0) return;
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined;
      void this.refresh().catch((error: unknown) => {
        for (const waiter of this.waiters.values()) waiter.reject(error);
      });
    });
  }

  async refresh(): Promise<void> {
    if (this.closed || this.parkRevision !== undefined || this.waiters.size === 0) return;
    if (this.refreshing) return await this.refreshing;
    this.refreshing = (async () => {
      if (!this.confirm) throw new Error('workflow_review_confirmation_missing');
      // Only these waiters belong to this confirmation. Independent lanes can
      // enter a new hold while its exact storage reads are still in flight.
      const confirmedWaiters = [...this.waiters];
      const snapshot = await this.confirm();
      if (this.parkRevision !== undefined || this.closed) return;
      if (snapshot.control !== 'running') {
        const boundary = new WorkflowControlBoundary(snapshot.control === 'cancel_requested' ? 'cancelled' : 'paused');
        for (const waiter of this.waiters.values()) waiter.reject(boundary);
        return;
      }
      let resolved = false;
      for (const [recordId, waiter] of confirmedWaiters) {
        if (this.waiters.get(recordId) !== waiter) continue;
        const row = snapshot.rows.find((candidate) => candidate.recordId === recordId);
        if (!row) throw new Error('workflow_invocation_intent_missing');
        if (holdReadiness(row) !== 'awaiting_person') { resolved = true; waiter.resolve(row); }
      }
      const allWaitersConfirmed = this.waiters.size === confirmedWaiters.length
        && confirmedWaiters.every(([id, waiter]) => this.waiters.get(id) === waiter);
      if (!resolved && this.inFlight === 0 && this.waiters.size > 0 && allWaitersConfirmed) {
        this.parkRevision = snapshot.revision;
        const boundary = new WorkflowControlBoundary('waiting_for_review');
        this.controller.abort(boundary);
        for (const waiter of this.waiters.values()) waiter.reject(boundary);
      }
    })();
    try { await this.refreshing; }
    finally { this.refreshing = undefined; this.schedule(); }
  }

  async wait(row: WorkflowCoordinatorInvocation, signal?: AbortSignal): Promise<WorkflowCoordinatorInvocation> {
    if (holdReadiness(row) !== 'awaiting_person') return row;
    assertWorkflowAdmissionSignal(signal);
    let detach = () => {};
    try {
      return await new Promise<WorkflowCoordinatorInvocation>((resolve, reject) => {
        const abort = () => {
          try { assertWorkflowAdmissionSignal(signal); }
          catch (error) { reject(error); }
        };
        signal?.addEventListener('abort', abort, { once: true });
        detach = () => signal?.removeEventListener('abort', abort);
        this.waiters.set(row.recordId, { resolve, reject });
        this.schedule();
      });
    } finally { detach(); this.waiters.delete(row.recordId); }
  }

  close(): void { this.closed = true; if (this.scheduled) clearImmediate(this.scheduled); this.onActivityChanged(); }
}

type TestFilmCapture = Promise<import('../browser/recording/routes').RunBrowserFilm>;

type TestFilmOccurrence = Readonly<{
  invocationId: string;
  fullyPassed: boolean;
  failedAtMs?: number;
  capture?: TestFilmCapture;
}>;

type PublishTestFilm = (film: Readonly<{
  invocationId: string;
  keep: boolean;
  fullyPassed: boolean;
  /** When its first step failed. */
  failedAtMs?: number;
  capture: TestFilmCapture;
}>) => Promise<void>;

type BrowserAnswersStatus = NonNullable<WorkflowProgressEnvelopeV1['answerRecording']>;
type RetainedBrowserAnswers = Parameters<NonNullable<WorkflowBrowserActionContext['answerRecording']>['retain']>[0];

export type WorkflowCoordinatorDependencies = Readonly<{
  tellSharedChartCheckRecipients?: (params: Readonly<{
    runId: string; kind: SharedChartCheckOccurrenceKindV1; crossing?: WorkflowMetricCrossingV1; signal?: AbortSignal;
  }>) => Promise<void>;
  /** Accept custody for publication after committing the passed verdict. */
  retainAnswerRecording?: (recording: RetainedBrowserAnswers) => void;
  publishTestFilm?: PublishTestFilm;
  keepPassedTestFilms?: boolean;
  /** Finish a passed test's film although it isn't kept, for a still of it. */
  finishPassedTestFilms?: boolean;
  serverId?: string;
  /** Owner of the admitted Run, including starts without an originating Session. */
  browserAccountId?: string;
  storageSignal?: AbortSignal;
  cleanupStop?: WorkflowCleanupStop;
  requesterWorkAttributionV1?: RequesterWorkAttributionV1;
  store: WorkflowCoordinatorStore;
  settleReviewUpdate?: (row: WorkflowCoordinatorInvocation) => Promise<void>;
  homeViewCheck?: WorkflowHomeViewCheckContext;
  readSavedPrompt?: (artifactId: string, signal?: AbortSignal) => Promise<string>;
  /** Origin-owned context readers. Their content is retained in the existing invocation input. */
  sessionContext?: Pick<WorkflowValueResolutionRuntime, 'resolveSessionContext' | 'resolveSessionContextField' | 'createSessionContextFieldResolver' | 'resolveDiscussionContext'>;
  executeStep: WorkflowStepExecutor;
  prepareStep?: WorkflowStepPreparer;
  /** Settle host-owned facts from this admitted Step's validated result before it feeds another block. */
  settleStepResult?: (params: Readonly<{
    step: WorkflowStep;
    invocation: WorkflowCoordinatorInvocation;
    execution: Parameters<WorkflowStepExecutor>[0];
    sessionId?: string;
    result: WorkflowJsonValue;
    recordReportOutcome?: (outcome: NonNullable<WorkflowProgressEnvelopeV1['reportOutcome']>) => void;
  }>) => Promise<WorkflowJsonValue>;
  settleFinalActionReport?: (input: Readonly<{
    runId: string;
    recordId: string;
    result: WorkflowJsonValue;
    signal?: AbortSignal;
  }>) => Promise<Pick<WorkflowFinalResultV1, 'result' | 'report'> | undefined>;
  action?: WorkflowActionExecutor;
  /** Opens this top-level source's newest completed look at the same Automation trigger. */
  readPriorWorkflowActionLook?: (blockId: string, actionId: string, input: Readonly<Record<string, WorkflowJsonValue>>,
    previousSampleInput?: string) => Readonly<{ result?: WorkflowJsonValue; listReading?: WorkflowAddressedListReadingV1 }> | undefined
      | Promise<Readonly<{ result?: WorkflowJsonValue; listReading?: WorkflowAddressedListReadingV1 }> | undefined>;
  createReviewPermissionRequestStore?: (invocationKey: string) => ActionExecutorContext['executionRunPermissionRequestStore'];
  settleActionObservation?: (execution: Extract<NonNullable<WorkflowCoordinatorInvocation['execution']>, { kind: 'action' }>,
    result: WorkflowJsonValue) => Promise<void>;
  /** Usage can rejoin from the same retained Action fact after claim recovery. */
  reconcileRetainedUsage?: boolean;
  /** Resolves the existing in-frame `step_witness` from the coordinator's just-committed `admitting` row before dispatch. */
  resolveActionStepWitness?: (params: Readonly<{
    recordId: string;
    context: ActionExecutorContext;
  }>) => WorkflowStepAdmissionWitness | undefined;
  /** Canonical Action & MCP broker connection used by `kind: 'code'` steps on Machine/Sandbox. */
  codeModeConnection?: ScriptToolConnection;
  /** Execution placement for `kind: 'code'` steps (`shared_server` is refused). */
  codeModePlacement?: WorkflowCodeStepPlacement;
  /** Managed Sandbox/target process owner used by `kind: 'code'` steps when `codeModePlacement === 'sandbox'`. */
  codeModeWorkspaceSource?: RunWorkflowCodeStepParams['workspaceSource'];
  resolveWorkspace: WorkflowWorkspaceResolver;
  /** Parks fresh effects without preventing observation of accepted native work. */
  waitForNewWorkAdmission?: (signal?: AbortSignal) => Promise<void>;
  /** The Home connection a repeatable admission waits on. */
  homeReadConnection?: HomeReadConnection;
  /** Takes this Run's place on the Machine again after it waited for a person; returns at once while it holds one. */
  takeStartCapacity?: (signal?: AbortSignal) => Promise<void>;
  allocateInvocationRecordId?: () => string;
  rootInvocationRecordId?: string;
  onReviewEntered?: (params: Readonly<{ runId: string; invocation: WorkflowCoordinatorInvocation }>) => Promise<void>;
  /** Publish committed leaf outcomes, including terminal failures; replay repairs the same publication. */
  onInvocationSettled?: (params: Readonly<{ runId: string; invocation: WorkflowCoordinatorInvocation; signal?: AbortSignal }>) => Promise<void>;
  resolveDiscussionReplyParent?: (params: Readonly<{ runId: string; invocation: WorkflowCoordinatorInvocation }>) =>
    Promise<NonNullable<WorkflowProgressEnvelopeV1['discussionReplyTo']>>;
  /** No Continue reaches this Run's computer: a step that would wait for one fails instead, with the same reason. */
  cannotBeContinued?: boolean;
}>;

export function createWorkflowCoordinator(deps: WorkflowCoordinatorDependencies): Readonly<{
  liveWorkProducer: LiveWorkProducerV1;
  refreshReviewHolds: () => Promise<void>;
  run: (params: Readonly<{
    runId: string;
    planSaveStart?: ExecutionContext['planSaveStart'];
    source?: WorkflowAcceptedSnapshotV1['source'];
    metadata?: WorkflowAcceptedSnapshotV1['metadata'];
    definition: WorkflowDefinitionV1;
    authoredDefinition: WorkflowDefinitionV1;
    inputs: Readonly<Record<string, WorkflowJsonValue>>;
    triggerEventValues?: readonly WorkflowTriggerEventValueV1[];
    executionSeed?: WorkflowRunExecutionSeedV1;
    testSelection?: WorkflowAcceptedSnapshotV1['testSelection'];
    executionTarget: WorkflowRunExecutionTargetV1;
    materializedLeaves: readonly WorkflowMaterializedLeafV1[];
    frozenChildren: Readonly<Record<string, WorkflowDefinitionV1>>;
    frozenChildrenSavedBy?: WorkflowAcceptedSnapshotV1['frozenChildrenSavedBy'];
    workDepth: number;
    authorization: WorkflowAcceptedAuthorizationV1;
    originSessionId?: string;
    heldOrigin?: HeldOriginSession;
    origin?: WorkflowAcceptedOriginV1;
    startedBy?: WorkflowAcceptedSnapshotV1['startedBy'];
    automationCause?: AutomationRunCause;
    /** Strictly admitted metric condition; execution is limited to the source-only accepted definition. */
    checkNow?: WorkflowSeriesCondition;
    approvedOperation?: WorkflowAcceptedSnapshotV1['approvedOperation'];
    hasApprovedOperation?: boolean;
    cancelCleanup?: true;
    /** Persisted observation fingerprint from the last succeeded Run's checkpoint. */
    previousObservationFingerprint?: Readonly<{ fingerprint: WorkflowJsonValue; workflowRevision?: WorkflowArtifactRevisionV1 }>;
    /** Home's idempotent reservation for this exact triggered Run and observation. */
    reserveObservation?: (fingerprint: WorkflowJsonValue) => Promise<boolean>;
    projectObservationFingerprint?: (value: WorkflowJsonValue) => WorkflowJsonValue;
    /** Current Workflow definition revision for revision-scoped fingerprint deduplication. */
    workflowRevision?: WorkflowArtifactRevisionV1;
    /** Bypasses observation fingerprint deduplication ("Run again anyway"). */
    bypassObservationDedupe?: boolean;
    /** The executor owns this Run from creation, so no earlier turns are unobserved. */
    observesRunFromStart?: boolean;
    signal?: AbortSignal;
  }>) => Promise<WorkflowCoordinatorResult>;
}> {
  let activeHolds: WorkflowReviewHolds | undefined;
  const attribution = deps.requesterWorkAttributionV1
    ? Object.freeze(RequesterWorkAttributionV1Schema.parse(deps.requesterWorkAttributionV1)) : { kind: 'unknown' as const };
  const activityListeners = new Set<() => void>();
  const publishActivity = () => { for (const listener of activityListeners) listener(); };
  const liveWorkProducer: LiveWorkProducerV1 = {
    read: () => ({ coverage: 'complete', items: activeHolds?.retainsMaterialWork ? [{
      category: 'workflow_run', ownerRef: activeHolds.runId,
      attribution, state: 'active',
    }] : [] }),
    subscribe: listener => { activityListeners.add(listener); return () => { activityListeners.delete(listener); }; },
  };
  return {
    liveWorkProducer,
    refreshReviewHolds: async () => { await activeHolds?.refresh(); },
    run: async ({ runId, planSaveStart, source, metadata, definition, authoredDefinition, inputs, triggerEventValues, executionSeed, testSelection, executionTarget, materializedLeaves, frozenChildren, frozenChildrenSavedBy, workDepth, authorization, originSessionId, heldOrigin, origin, startedBy, automationCause, checkNow, approvedOperation, hasApprovedOperation, cancelCleanup, previousObservationFingerprint, reserveObservation, workflowRevision, bypassObservationDedupe, observesRunFromStart, signal, projectObservationFingerprint }) => {
      if (checkNow !== undefined && selectWorkflowMetricCheckNowSource(definition, checkNow) === undefined) {
        return { state: 'failed', reason: 'check_now_unsupported' };
      }
      const rootOwnerKey = deps.rootInvocationRecordId ?? workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      const holds = new WorkflowReviewHolds(runId, publishActivity);
      activeHolds = holds;
      publishActivity();
      const trackedStore = new Proxy(deps.store, {
        get(target, property, receiver) {
          const value: unknown = Reflect.get(target, property, receiver);
          // The local definition projection has no in-flight storage work to track.
          if (property === 'readEditedSequence') return value;
          return typeof value === 'function'
            ? (...args: unknown[]) => holds.track(() => Reflect.apply(value, target, args))
            : value;
        },
      });
      holds.confirm = () => trackedStore.confirmReviewHolds({ runId, recordIds: [...holds.waiters.keys()] });
      const turnObservation = { fromStart: observesRunFromStart === true, unresolvedLeaves: 0, ids: new Set<string>() };
      const observedTurns = () => turnObservation.fromStart && turnObservation.unresolvedLeaves === 0
        ? { observedAgentTurns: turnObservation.ids.size } : {};
      let settlePurposeFailure: ((facts: WorkflowPurposeFailureFacts) => ReturnType<typeof readWorkflowPurposeFailure>) | undefined;
      const browserRun = createWorkflowBrowserRun(runId, definition.purpose === 'test' ? { deps, runId } : undefined);
      let fullyPassed = false;
      const outsideServiceOrigins = definition.purpose === 'suite' ? new Set<string>() : undefined;
      const observeOutsideServiceOrigin = outsideServiceOrigins
        ? (origin: string) => { outsideServiceOrigins.add(origin); }
        : undefined;
      const dispatchedBrowserSets: ExecutionContext['dispatchedBrowserSets'] = new Map();
      const changedSuite = source?.kind === 'inline' && source.sourceArtifactId !== undefined
        && definition.purpose === 'suite' && !executionSeed;
      let recording: RetainedBrowserAnswers | undefined;
      let handedOverRecording = false;
      let recordingInterrupted = false;
      const discardRecording = () => recording?.dispose();
      signal?.addEventListener('abort', discardRecording, { once: true });
      const publishRecording = async (answerRecording: BrowserAnswersStatus) => {
        try {
          const owner = await trackedStore.readByLogicalInvocation(rootOwnerKey);
          if (owner) await trackedStore.commitFact({ key: owner.key, lifecycle: owner.lifecycle, answerRecording });
        } catch {
          // A disconnected Home can still settle the verdict through its existing recovery.
          logger.warn('[workflows] Browser recording progress could not be published.');
        }
      };
      const retainAnswerRecording = deps.retainAnswerRecording;
      const answerRecording: WorkflowBrowserActionContext['answerRecording'] = changedSuite && retainAnswerRecording ? {
        async retain(next) {
          if (!observesRunFromStart || cancelCleanup || signal?.aborted) {
            next.dispose();
            return false;
          }
          if (recording) {
            next.dispose();
            throw new Error('browser_request_rules_recording_unavailable');
          }
          recording = next;
          await publishRecording({ status: 'recording' });
          return true;
        },
        browserClosed: count => signal?.aborted || count === 0 ? Promise.resolve() : publishRecording({ status: 'recording', count }),
      } : undefined;
      try {
        const seed = executionSeed ? await prepareWorkflowExecutionSeed({ executionSeed, runId, definition: authoredDefinition,
          frozenChildren, inputs, triggerEventValues, store: trackedStore, invocationKey: workflowInvocationKey }) : undefined;
        const browserPreparations = createWorkflowBrowserPreparations({ definition, frozenChildren });
        const hasBrowserSet = hasBrowserPreparation({ materializedLeaves });
        if (hasBrowserSet && !turnObservation.fromStart) {
          await browserPreparations.restore({
            completed: () => trackedStore.listByLifecycle({ runId, lifecycles: ['completed'] }),
            parent: key => trackedStore.read(key),
            isCurrent: async row => row.memberOrdinal !== undefined && (await trackedStore.readCurrent({
              runId, blockId: row.path.blockId, scope: row.path.scope, memberOrdinal: row.memberOrdinal, parentKey: row.parentKey,
            }))?.recordId === row.recordId,
          });
        }
        const root: Frame = {
          scopeRunId: runId,
          conversationOwnerKey: rootOwnerKey,
          resultContext: { definition, frozenChildren, runInputs: inputs, triggerEventValues, seed },
          blocks: workflowDefinitionInvocationBlocksV1(definition),
          scope: [],
          collectedFailures: false,
        };
        let selectedTestScopes: Map<string, WorkflowInvocationPath['scope'][] | null> | undefined;
        if (testSelection) {
          selectedTestScopes = new Map(testSelection.testBlockIds.map(id => [id, []]));
          for (const test of testSelection.tests) {
            if (test.scope === undefined) selectedTestScopes.set(test.blockId, null);
            else selectedTestScopes.get(test.blockId)?.push(test.scope);
          }
        }
        const context = withAbortSignal({
          runId, planSaveStart, source, definition, authoredDefinition, inputs, executionTarget, materializedLeaves, frozenChildren, frozenChildrenSavedBy,
          readRunTitle: () => readWorkflowRunDisplayMetadataV1({
            source: source ?? { kind: 'inline' }, metadata, accepted: { authoredDefinition, inputs },
          }, () => authoredDefinition)?.title,
          workSuggestionReadActions: readWorkSuggestionActionBindings(authoredDefinition), seed, selectedTestScopes,
          workDepth, sourceKey: '$root', authorization, originSessionId, heldOrigin, origin, startedBy, automationCause,
          workflowReviewDocument: readAdmittedReviewWorkflowDocumentV1({ inputs, origin }),
          startReviewedProfiles: readWorkflowStartReviewedProfiles({ source, origin, authoredDefinition, approvedOperation }),
          ...(hasApprovedOperation === undefined ? {} : { hasApprovedOperation }),
          rootOwnerKey: root.conversationOwnerKey,
          deps: { ...deps, store: trackedStore,
            ...(deps.sessionContext ? { sessionContext: {
              ...(deps.sessionContext.resolveSessionContext ? { resolveSessionContext: (...args: Parameters<NonNullable<WorkflowValueResolutionRuntime['resolveSessionContext']>>) =>
                holds.track(() => deps.sessionContext!.resolveSessionContext!(...args)) } : {}),
              ...(deps.sessionContext.resolveSessionContextField ? { resolveSessionContextField: (field: Parameters<NonNullable<WorkflowValueResolutionRuntime['resolveSessionContextField']>>[0]) =>
                holds.track(() => deps.sessionContext!.resolveSessionContextField!(field)) } : {}),
              ...(deps.sessionContext.createSessionContextFieldResolver ? { createSessionContextFieldResolver: () => {
                const resolve = deps.sessionContext!.createSessionContextFieldResolver!();
                return (field: Parameters<typeof resolve>[0]) => holds.track(() => resolve(field));
              } } : {}),
              ...(deps.sessionContext.resolveDiscussionContext ? { resolveDiscussionContext: (scope: 'addressing_message' | 'so_far') =>
                holds.track(() => deps.sessionContext!.resolveDiscussionContext!(scope)) } : {}),
            } } : {}),
            ...(deps.takeStartCapacity ? { waitForNewWorkAdmission: async (stepSignal?: AbortSignal) => {
              await deps.waitForNewWorkAdmission?.(stepSignal);
              await holds.track(() => deps.takeStartCapacity!(stepSignal));
            } } : {}),
            executeStep: (input) => holds.track(() => deps.executeStep(input)),
            ...(deps.prepareStep ? { prepareStep: (input: Parameters<WorkflowStepPreparer>[0]) => holds.track(() => deps.prepareStep!(input)) } : {}),
            resolveWorkspace: (input) => holds.track(() => deps.resolveWorkspace(input)),
            ...(deps.onInvocationSettled ? { onInvocationSettled: (input: Parameters<NonNullable<typeof deps.onInvocationSettled>>[0]) =>
              holds.track(() => deps.onInvocationSettled!(input)) } : {}),
            ...(deps.onReviewEntered ? { onReviewEntered: (input: Parameters<NonNullable<typeof deps.onReviewEntered>>[0]) => holds.track(() => deps.onReviewEntered!(input)) } : {}),
            allocateInvocationRecordId: deps.allocateInvocationRecordId ?? randomUUID },
          settlesCaughtFailures: false, admissionGate: new KeyedAdmissionGate(), signal, holds, turnObservation, browserRun, dispatchedBrowserSets,
          hasBrowserSet, browserPreparations, browserPreparationScope: browserPreparations.root, answerRecording, observeOutsideServiceOrigin,
        } satisfies ExecutionContext, holds.controller.signal);
        // Failed/stopped containers may never revisit their children. Recover
        // those committed leaf publications before traversing the frontier.
        if (!cancelCleanup && deps.onInvocationSettled) {
          const terminal = await trackedStore.listByLifecycle({ runId, lifecycles: ['failed', 'cancelled'] });
          for (const invocation of terminal) {
            if (invocation.blockKind === 'step' || invocation.blockKind === 'action') {
              await deps.onInvocationSettled({ runId, invocation, ...(signal ? { signal } : {}) });
            }
          }
        }
        if (deps.reconcileRetainedUsage && deps.settleActionObservation) {
          const retained = await trackedStore.listByLifecycle({ runId,
            lifecycles: WORKFLOW_PAID_WORK_RETAINED_LIFECYCLES });
          await Promise.all(retained.map((invocation) => settleRetainedActionObservation(context, invocation)));
        }
        if (definition.purpose) settlePurposeFailure = facts => readWorkflowPurposeFailure(context, root, facts);
        else if (hasBrowserSet) {
          settlePurposeFailure = async facts => facts.browserFailure ?? await readRecordedBrowserFailure(context, root);
        }
        if (cancelCleanup) {
          const reason = await unwindCancelledWorkflow(root, context);
          const browserFailure = await settlePreparedBrowsers(browserRun);
          const failure = settlePurposeFailure ? await settlePurposeFailure({ browserFailure }) : undefined;
          return { state: 'cancelled', ...(failure ?? (reason === undefined ? {} : { reason })) };
        }
        if (testSelection?.tests.length === 0) {
          assertWorkflowAbortSignal(context);
          const reason = await readWorkflowPurposeNoWork(context, root);
          if (reason) return { state: 'skipped', reason, skippedReason: reason };
        }
        await reserveOwnedNativeInputs(context, root.resultContext);
        const initialRoot = deps.rootInvocationRecordId === undefined
          ? await trackedStore.read(rootOwnerKey)
          : await trackedStore.readByLogicalInvocation(deps.rootInvocationRecordId);
        const runContext = initialRoot?.lifecycle === 'cancel_requested'
          ? (() => {
            const initialCancel = new AbortController();
            initialCancel.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
            return withAbortSignal(context, initialCancel.signal);
          })()
          : context;
        const frontier = await runContext.deps.store.readFrontier();
        let resolvedObservationFingerprint: WorkflowJsonValue | undefined;
        const observationFingerprintRef = seed?.kind === 'test_step' ? undefined : definition.observationFingerprint;
        const observationProducer = observationFingerprintRef?.kind === 'result' || observationFingerprintRef?.kind === 'workspace'
          ? observationFingerprintRef.producer
          : undefined;
        const observationEvaluatesBeforeBody = observationFingerprintRef !== undefined && observationProducer === undefined;
        const observationProducerIndex = findWorkflowRootReferenceCompletionIndex(definition.blocks, observationFingerprintRef);
        const observationProducerId = definition.blocks[observationProducerIndex]?.id;
        const cursor = frontier.sequenceCursor;
        const producerPosition = observationProducerId === undefined ? -1 : cursor
          ? cursor.passed.indexOf(observationProducerId) : observationProducerIndex;
        const producerAlreadyPassed = producerPosition >= 0 && (cursor !== undefined || producerPosition < frontier.nextBlockOrdinal);
        const evaluateObservationFingerprint = async (): Promise<void> => {
          const reference = observationFingerprintRef;
          if (reference === undefined || resolvedObservationFingerprint !== undefined) return;
          // Compare only a complete reading. On reclaim, inspect the persisted
          // failures through the producer, since later work may already have run.
          if (observationProducerIndex >= 0) {
            if (root.collectedFailures) return;
            if (producerAlreadyPassed) {
              const locate = createWorkflowAuthoredOccurrenceLocatorV1(definition, frozenChildren);
              const throughProducer = cursor && new Set(cursor.passed.slice(0, producerPosition + 1));
              if (await hasCurrentWorkflowFailure(runId, deps.store, path => {
                const rootOrdinal = locate(path)?.order[0];
                if (rootOrdinal === undefined) return false;
                return throughProducer ? throughProducer.has(definition.blocks[rootOrdinal]?.id ?? '') : rootOrdinal <= producerPosition;
              })) return;
            }
          }
          let fingerprint: WorkflowJsonValue;
          try {
            fingerprint = await resolveWorkflowValueReference(
              reference,
              createResolutionRuntime(inputs, root, deps.store, deps.sessionContext),
            );
          } catch (error) {
            if (!(error instanceof WorkflowInputResolutionError) || error.code !== 'missing_reference') throw error;
            if (reference.kind === 'result' && reference.optional) return;
            if (reference.kind === 'input' && !Object.hasOwn(inputs, reference.name)
              && definition.inputs.some(input => input.name === reference.name && !input.required)) return;
            throw error;
          }
          if (projectObservationFingerprint) fingerprint = projectObservationFingerprint(fingerprint);
          // A check without a reading has nothing to compare: the Run goes on.
          if (fingerprint === null || fingerprint === '') return;
          resolvedObservationFingerprint = fingerprint;
          if (!bypassObservationDedupe && (reserveObservation
            ? !await reserveObservation(fingerprint)
            : previousObservationFingerprint !== undefined
              && sameStrictJsonValue(previousObservationFingerprint.fingerprint, fingerprint)
              && sameStrictJsonValue(previousObservationFingerprint.workflowRevision, workflowRevision))) {
            throw new WorkflowFinishNoWorkTermination('unchanged', 'Observation fingerprint unchanged since last accepted handoff');
          }
        };
        await executeWorkflowBody(root, runContext, async () => {
          if (observationEvaluatesBeforeBody || producerAlreadyPassed) {
            await evaluateObservationFingerprint();
          }
          await executeOrderedWorkflowSequence({
            blocks: definition.blocks, start: cursor ? 0 : frontier.nextBlockOrdinal, scope: [], frame: root, context: runContext,
            key: workflowSequenceKeyV1('$root', 'body'),
            cursor,
            advance: async (nextBlockOrdinal, _last, block, ordered, sequenceCursor) => {
              await runContext.deps.store.commitFrontier({ nextBlockOrdinal, ordered, sequenceCursor });
              if (block && block.id === observationProducerId) await evaluateObservationFingerprint();
            },
          });
          assertWorkflowAbortSignal(runContext);
        });
        if (checkNow !== undefined) await persistWorkflowMetricCheckNowReading(checkNow, root, runContext);
        // A reclaimed pause drains already-owned input, then hands off paused
        // even when that input was the last leaf in the definition.
        assertWorkflowAbortSignal(runContext);
        if (seed && !await seed.readSelected()) throw new WorkflowExecutionSeedError('workflow_seed_cut_invalid');
        const deferFilmSettlement = (cursor ? cursor.passed.length === 0 : frontier.nextBlockOrdinal === 0) && observesRunFromStart !== false
          && !seed && !definition.finalOutput && canDeferTestFilmSettlement(browserRun, deps);
        const browserFailure = deferFilmSettlement ? undefined : await settlePreparedBrowsers(browserRun);
        const failure = settlePurposeFailure ? await settlePurposeFailure({ browserFailure }) : browserFailure;
        if (failure) return { state: 'failed', ...failure };
        if (definition.purpose) {
          const reason = await readWorkflowPurposeNoWork(context, root);
          if (reason) return { state: 'skipped', reason, skippedReason: reason, ...observedTurns() };
        }
        const finalOutputRef = seed?.kind === 'test_step' ? undefined : definition.finalOutput;
        let finalProducer: WorkflowCoordinatorInvocation | undefined;
        let selectedProducer: WorkflowCoordinatorInvocation | undefined;
        const selectedOutput = finalOutputRef
          ? await resolveWorkflowValueReference(finalOutputRef, createResolutionRuntime(
            inputs, root, deps.store, deps.sessionContext, record => {
              finalProducer ??= record;
              selectedProducer = record;
            },
          ))
          : undefined;
        const selectedStep = finalOutputRef
          ? findWorkflowStepById(definition.blocks, finalOutputRef.producer.blockId)
          : undefined;
        const reportProducer = selectedProducer?.blockKind === 'action' && selectedProducer.runId === runId
          ? selectedProducer
          : undefined;
        const settledReport = selectedOutput !== undefined && reportProducer
          ? await deps.settleFinalActionReport?.({ runId, recordId: reportProducer.recordId, result: selectedOutput, signal })
          : undefined;
        signal?.throwIfAborted();
        const finalResult = selectedOutput === undefined || !finalProducer
          ? undefined
          : createWorkflowFinalResult(selectedStep, selectedOutput, settledReport ? reportProducer! : finalProducer, runId, settledReport);
        const finalOutput = finalResult ? finalResult.result.value : selectedOutput;
        const completedWithFailures = root.collectedFailures || await hasCurrentWorkflowFailure(context.runId, context.deps.store);
        fullyPassed = !completedWithFailures;
        if (deferFilmSettlement) await settlePreparedBrowsers(browserRun, fullyPassed);
        if (recording && retainAnswerRecording && !completedWithFailures && !signal?.aborted) {
          retainAnswerRecording(recording);
          handedOverRecording = true;
        }
        return {
          state: 'succeeded',
          ...(completedWithFailures ? { completedWithFailures: true } : {}),
          ...(finalOutput === undefined ? {} : { finalOutput }),
          ...(finalResult ? { finalResult } : {}),
          ...(resolvedObservationFingerprint !== undefined ? { observationFingerprint: resolvedObservationFingerprint } : {}),
        };
      } catch (error) {
        let checkNowSourceFailed = false;
        if (checkNow !== undefined && error instanceof WorkflowLeafFailure) {
          checkNowSourceFailed = await persistWorkflowMetricCheckNowFailure(trackedStore, rootOwnerKey, runId, checkNow.series.producer.blockId, error.code);
        }
        if (settlePurposeFailure && isWorkflowCancellationBoundary(error)) {
          const browserFailure = await settlePreparedBrowsers(browserRun);
          const failure = await settlePurposeFailure({ browserFailure });
          if (failure) return { state: 'cancelled', ...failure,
            ...(error instanceof WorkflowLeafFailure ? { terminalCancellation: 'child_cancelled' } : {}) };
        } else if (!signal?.aborted) {
          const thrown = settlePurposeFailure ? workflowHandlerFailure(error) : undefined;
          if (thrown || error instanceof WorkflowFinishNoWorkTermination
            || (!settlePurposeFailure && error instanceof WorkflowLeafFailure)) {
            const browserFailure = await settlePreparedBrowsers(browserRun);
            const failure = settlePurposeFailure
              ? await settlePurposeFailure({ browserFailure, thrownCode: thrown?.code })
              : browserFailure;
            if (failure) return { state: 'failed', ...failure };
          }
        }
        if (error instanceof WorkflowFinishNoWorkTermination) {
          let completedWithFailures = false;
          if (reserveObservation && error.skippedReason === 'no_work') {
            const locate = createWorkflowAuthoredOccurrenceLocatorV1(definition, frozenChildren);
            completedWithFailures = await hasCurrentWorkflowFailure(runId, trackedStore, path => locate(path)?.inCleanup === false);
          }
          return {
            state: 'skipped',
            reason: error.skippedReason,
            skippedReason: error.skippedReason,
            ...(completedWithFailures ? { completedWithFailures: true } : {}),
            ...observedTurns(),
            ...(error.summary !== undefined ? { skippedSummary: error.summary } : {}),
          };
        }
        if (error instanceof WorkflowControlBoundary) {
          recordingInterrupted = error.state === 'waiting_for_review' || error.state === 'paused';
          return { state: error.state, ...(error.code ? { reason: error.code } : {}),
            ...(error.state === 'waiting_for_review' ? { parkRevision: holds.parkRevision } : {}) };
        }
        if (error instanceof WorkflowLeafFailure) return { state: checkNowSourceFailed ? 'failed' : error.state, reason: error.code,
          ...(!checkNowSourceFailed && error.state === 'cancelled' ? { terminalCancellation: 'child_cancelled' } : {}),
          ...(error.code === SAVED_CONTENT_AUTHORSHIP_REQUIRED && error.failureCause !== undefined
            ? { reasonMessage: error.reasonMessage, failureCause: error.failureCause } : {}) };
        if (error instanceof WorkflowInvocationSettlementFailure && error.terminal) return { state: 'failed', reason: error.code };
        if (error instanceof WorkflowInputResolutionError || error instanceof WorkflowExecutionSeedError) return { state: 'failed', reason: error.code };
        if (error instanceof WorkflowStepSelectionErrorV1) return { state: 'failed', reason: error.code };
        if (!signal?.aborted) {
          const failure = parseActionExecuteFailure(error);
          // A Home that is away gave no answer: the Run stays claimable and recovery takes it up again.
          if (failure && failure.errorCode !== 'server_unreachable') {
            // Unavailable input reads retain their admitted intent for Resume.
            // If recording attention also fails, lease reclaim still owns recovery.
            const owner = await trackedStore.readByLogicalInvocation(rootOwnerKey);
            if (!owner) throw error;
            await trackedStore.commitFact({ key: owner.key, lifecycle: 'needs_attention',
              reason: failure.errorCode, reasonMessage: failure.error,
              failureCause: projectActionFailureCauseV1(error) });
            return { state: 'interrupted', reason: failure.errorCode };
          }
        }
        throw error;
      } finally {
        if (!handedOverRecording) discardRecording();
        signal?.removeEventListener('abort', discardRecording);
        await settlePreparedBrowsers(browserRun);
        if (outsideServiceOrigins?.size) {
          try {
            const root = await trackedStore.readByLogicalInvocation(rootOwnerKey);
            if (root) {
              await trackedStore.commitFact({ key: root.key, lifecycle: root.lifecycle,
                outsideServiceOrigins: [...new Set([...(root.outsideServiceOrigins ?? []), ...outsideServiceOrigins])].sort(),
              });
            }
          } catch {
            logger.warn('[workflows] Browser outside service origins could not be published.');
          }
        }
        if (browserRun.automatic.film) {
          const { capture, failedAtMs } = browserRun.film;
          publishTestFilm(deps, { invocationId: rootOwnerKey, fullyPassed, capture, failedAtMs });
        }
        if (!handedOverRecording && changedSuite) {
          const prior = await trackedStore.readInvocationBindingRow(rootOwnerKey).catch(() => undefined);
          if (recording || prior?.progress.answerRecording?.status === 'recording') {
            await publishRecording({ status: 'unsaved', count: recording?.count() ?? prior?.progress.answerRecording?.count ?? 0,
              errorCode: recording && !recordingInterrupted && (!signal?.aborted || classifyWorkflowAbort(signal) === 'cancelled') ? 'browser_har_run_did_not_pass' : 'browser_har_recording_lost' }).catch(() => {});
          }
        }
        holds.close();
        if (activeHolds === holds) activeHolds = undefined;
      }
    },
  };
}

function readWorkSuggestionActionBindings(definition: WorkflowDefinitionV1): ReadonlyMap<string, string> | undefined {
  const sources = readSessionWorkSuggestionRecipeV1(definition)?.sourceActionIds;
  return sources?.length ? new Map(sources.map((actionId, index) => [workSuggestionSourceReadV1(index).blockId, actionId])) : undefined;
}

type ExecutionContext = Readonly<{
  runId: string;
  planSaveStart?: Readonly<{ project: WorkflowAcceptedSnapshotV1['workspaceTarget']['project']; requesterAccountId: string }>;
  selectedTestScopes?: ReadonlyMap<string, readonly WorkflowInvocationPath['scope'][] | null>;
  seed?: Awaited<ReturnType<typeof prepareWorkflowExecutionSeed>>;
  source?: WorkflowAcceptedSnapshotV1['source'];
  definition: WorkflowDefinitionV1;
  authoredDefinition: WorkflowDefinitionV1;
  readRunTitle: () => string | undefined;
  workSuggestionReadActions?: ReadonlyMap<string, string>;
  suiteBrowserProfileId?: string;
  selectedDefinitionRevision?: WorkflowProgressEnvelopeV1['definitionRevision'];
  agentEdited?: boolean;
  structuralSequence?: Readonly<{
    revision: WorkflowRunDefinitionRevisionV1;
    expectedDefinitionRevision: WorkflowRunDefinitionRevisionV1;
  }>;
  inputs: Readonly<Record<string, WorkflowJsonValue>>;
  authorization: WorkflowAcceptedAuthorizationV1;
  executionTarget: WorkflowRunExecutionTargetV1;
  materializedLeaves: readonly WorkflowMaterializedLeafV1[];
  frozenChildren: Readonly<Record<string, WorkflowDefinitionV1>>;
  frozenChildrenSavedBy?: WorkflowAcceptedSnapshotV1['frozenChildrenSavedBy'];
  sourceKey: string;
  workDepth: number;
  projectWorkspace?: WorkflowWorkspaceSource;
  rootOwnerKey: string;
  originSessionId?: string;
  heldOrigin?: HeldOriginSession;
  origin?: WorkflowAcceptedOriginV1;
  startedBy?: WorkflowAcceptedSnapshotV1['startedBy'];
  automationCause?: AutomationRunCause;
  startReviewedProfiles?: ReadonlyMap<string, WorkflowStartReviewedProfile>;
  hasApprovedOperation?: boolean;
  signal?: AbortSignal;
  alwaysAdmissionSignal?: AbortSignal;
  inCancelCleanup?: boolean;
  inAlwaysHandler?: true;
  cleanupStep?: Readonly<{ signal: AbortSignal; parentSignal?: AbortSignal }>;
  inWorkflowHandler?: boolean;
  settlesCaughtFailures: boolean;
  browserRun: ReturnType<typeof createWorkflowBrowserRun>;
  answerRecording?: WorkflowBrowserActionContext['answerRecording'];
  observeOutsideServiceOrigin?: WorkflowBrowserActionContext['observeOutsideServiceOrigin'];
  wrappedTestFilm?: Readonly<{
    parentKey: string;
    blockId: string;
    retain: (occurrence: TestFilmOccurrence) => void;
  }>;
  hasBrowserSet: boolean;
  browserPreparations: ReturnType<typeof createWorkflowBrowserPreparations>;
  browserPreparationScope: ExecutionContext['browserPreparations']['root'];
  dispatchedBrowserSets: Map<string, Parameters<NonNullable<ActionExecutorContext['browserRequestRulesRun']>['retain']>[3]>;
  admissionGate: KeyedAdmissionGate;
  oneAtATime?: OptionalSemaphore | undefined;
  workflowReviewDocument?: ActionExecutorContext['workflowReviewDocument'];
  reviewEngineAdmissionReads?: () => NonNullable<ActionExecutorContext['reviewEngineAdmissionReads']>;
  holds: WorkflowReviewHolds;
  turnObservation: { fromStart: boolean; unresolvedLeaves: number; ids: Set<string> };
  deps: WorkflowCoordinatorDependencies & Readonly<{
    allocateInvocationRecordId: () => string;
  }>;
}>;

type WorkflowBrowserActionContext = NonNullable<ActionExecutorContext['browserRequestRulesRun']>;

const unavailableTestFilm = { kind: 'unavailable', reason: 'capture_unavailable' } as const;

function createWorkflowBrowserRun(invocationId: string, test?: Readonly<{ deps: WorkflowCoordinatorDependencies; runId: string }>) {
  const automatic: NonNullable<WorkflowBrowserActionContext['automaticBrowser']> = { pendingOpens: new Set() };
  const rulesFinishes: RetainedWorkflowBrowserRules = new Map();
  const film: {
    handle?: Parameters<NonNullable<typeof automatic.film>['retainFinish']>[0];
    capture?: TestFilmCapture;
    failedAtMs?: number;
    missingReason?: string;
  } = {};
  let releaseRecordingBrowser: (() => void) | undefined;
  const accountId = test?.deps.browserAccountId;
  if (test?.deps.publishTestFilm && accountId) {
    automatic.film = { requesterAccountId: accountId,
      noteUnavailable: reason => { film.missingReason = reason; },
      retainFinish: handle => { film.handle = handle; } };
    releaseRecordingBrowser = retainWorkflowRecordingBrowser(workflowBrowserSessionId(invocationId, accountId),
      test.runId, accountId, automatic);
  }
  return { invocationId, automatic, rulesFinishes, film, releaseRecordingBrowser };
}

function publishTestFilm(deps: WorkflowCoordinatorDependencies, occurrence: TestFilmOccurrence) {
  if (!deps.publishTestFilm) return;
  void deps.publishTestFilm({ invocationId: occurrence.invocationId, keep: deps.keepPassedTestFilms === true || !occurrence.fullyPassed,
    fullyPassed: occurrence.fullyPassed, ...(occurrence.failedAtMs === undefined ? {} : { failedAtMs: occurrence.failedAtMs }),
    capture: occurrence.capture ?? Promise.resolve(unavailableTestFilm) })
    .catch(() => logger.warn('[workflows] Test film publication failed.'));
}

function readSuiteTestFilmSink(context: ExecutionContext, parentKey: string | undefined, blockId: string) {
  const sink = context.wrappedTestFilm;
  return sink && sink.parentKey === parentKey && sink.blockId === blockId ? sink.retain : undefined;
}

function canDeferTestFilmSettlement(browser: ExecutionContext['browserRun'], deps: WorkflowCoordinatorDependencies) {
  // A deferred rule result can still change the verdict, so it must settle first.
  return browser.film.handle !== undefined && deps.keepPassedTestFilms !== true
    && deps.finishPassedTestFilms !== true && browser.rulesFinishes.size === 0;
}

async function settlePreparedBrowsers(browser: ExecutionContext['browserRun'], discardFilm = false) {
  const finish = browser.automatic.finish;
  browser.automatic.finish = undefined;
  const release = browser.releaseRecordingBrowser;
  browser.releaseRecordingBrowser = undefined;
  release?.();
  await Promise.allSettled(browser.automatic.pendingOpens);
  if (release && !browser.film.handle) {
    logger.warn('[recording] Run film unavailable', { invocationId: browser.invocationId,
      reasonCode: browser.film.missingReason ?? 'no_automatic_browser_open' });
  }
  if (finish) {
    const close = async () => {
      try { await finish(); }
      catch { logger.warn('[workflows] Automatic Browser cleanup failed.'); }
    };
    const film = browser.film.handle;
    if (film) {
      if (discardFilm) {
        try { await film.discard(); }
        catch { logger.warn('[workflows] Local test film cleanup failed.'); }
      } else {
        // Keep the Browser until Recorder has received its final frames.
        const sourceStopped = Promise.withResolvers<void>();
        browser.film.capture = Promise.resolve().then(() => film.finish(sourceStopped.resolve)).catch(error => {
          logger.warn('[recording] Run film finish failed', { invocationId: browser.invocationId,
            failureCause: projectActionFailureCauseV1(error, 'recording.capture_finish') });
          return unavailableTestFilm;
        }).finally(sourceStopped.resolve);
        await sourceStopped.promise;
      }
    }
    // The next test can need this sign-in or this Browser place. Encoding and upload can continue after cleanup.
    await close();
  }
  return settlePreparedBrowserRules(browser.rulesFinishes);
}

function isPreparedBrowserFailure(reason: string | undefined) {
  return reason === BROWSER_REQUEST_UNANSWERED || reason === BROWSER_REQUEST_RULES_UNSUPPORTED;
}

async function readUnrecordedBrowserFailure(context: ExecutionContext, frame: Frame, browserSessionId?: string) {
  if (context.inWorkflowHandler || context.inCancelCleanup || context.signal?.aborted) return undefined;
  for (const entry of context.browserRun.rulesFinishes.values()) {
    if (browserSessionId && entry.browserSessionId !== browserSessionId) continue;
    const failure = entry.read();
    if (failure && !await readRecordedBrowserFailure(context, frame, failure)) return failure;
  }
  return undefined;
}

type WorkflowPurposeFailureFacts = Readonly<{
  thrownCode?: string;
  browserFailure?: Awaited<ReturnType<typeof settlePreparedBrowsers>>;
  ownerKey?: string;
  setupGroup?: true;
}>;

/**
 * Synchronous in-process abort classification shared by every admission
 * boundary. This performs no store I/O: fail-stop and pushed Stop stay
 * responsive without a full persisted control pre-read.
 */
export function assertWorkflowAdmissionSignal(signal: AbortSignal | undefined): void {
  switch (classifyWorkflowAbort(signal)) {
    case 'waiting_for_review':
      throw new WorkflowControlBoundary('waiting_for_review');
    case 'interrupted':
      throw new WorkflowRuntimeInterruption();
    case 'cancelled':
    case 'fail_stop':
      throw new WorkflowControlBoundary('cancelled');
    case 'none':
      break;
  }
}

function assertWorkflowAbortSignal(context: ExecutionContext): void {
  assertWorkflowAdmissionSignal(context.signal);
}

async function reconcileAdmissionRefusal(context: ExecutionContext): Promise<void> {
  assertWorkflowAbortSignal(context);
  const control = await context.deps.store.readControl(context.runId);
  if (control === 'pause_requested') throw new WorkflowControlBoundary('paused');
  if (control === 'cancel_requested' && !context.inCancelCleanup) throw new WorkflowControlBoundary('cancelled');
}

/** A row under a replaced attempt is historical even when its own slot has no replacement. */
export async function* currentWorkflowRows(
  context: Readonly<{ runId: string; deps: Readonly<{ store: WorkflowCoordinatorStore }> }>,
  lifecycle: 'failed' | 'completed', ownerKey?: string, includePriorBrowserMisses = false,
) {
  if (lifecycle === 'failed' && !includePriorBrowserMisses && await context.deps.store.hasRecordedFailure?.() === false) return;
  const lifecycles = includePriorBrowserMisses ? [lifecycle, 'superseded' as const] : [lifecycle];
  for (const occurrence of await context.deps.store.listByLifecycle({ runId: context.runId, lifecycles })) {
    const priorBrowserMiss = occurrence.lifecycle === 'superseded';
    if (priorBrowserMiss && occurrence.reason !== BROWSER_REQUEST_UNANSWERED) continue;
    let row: WorkflowCoordinatorInvocation | undefined = occurrence;
    let underOwner = ownerKey === undefined;
    let insideFailedSetup = false;
    let outerWorkflow: WorkflowCoordinatorInvocation | undefined;
    while (row && row.blockId !== '$root') {
      if (row.memberOrdinal === undefined) break;
      const selected = await context.deps.store.readCurrent({ runId: context.runId, blockId: row.blockId,
        scope: row.path.scope, memberOrdinal: row.memberOrdinal, ...(row.parentKey ? { parentKey: row.parentKey } : {}) });
      if (!selected || (selected.recordId !== row.recordId && !(priorBrowserMiss && row === occurrence
        && (selected.logicalInvocationRecordId ?? selected.recordId) === (row.logicalInvocationRecordId ?? row.recordId)))) break;
      if (row.blockKind === 'workflow') outerWorkflow = row;
      if (row.parentKey === ownerKey) underOwner = true;
      if (row !== occurrence && row.blockKind === 'group' && row.lifecycle === 'failed'
        && row.reason === WORKFLOW_NOT_SET_UP) insideFailedSetup = true;
      row = row.parentKey ? await context.deps.store.read(row.parentKey) : undefined;
    }
    if (underOwner && (row === undefined || row.blockId === '$root')) yield { occurrence, insideFailedSetup, outerWorkflow };
  }
}

async function readRecordedBrowserFailure(context: ExecutionContext, frame: Frame, expected?: {
  reason: string;
  reasonMessage: string;
}) {
  const invocationId = context.browserRun.invocationId;
  const owner = invocationId === context.runId ? undefined : await context.deps.store.readByLogicalInvocation(invocationId);
  const ownScopeLength = owner ? owner.path.scope.length + 1 : 0;
  for await (const { occurrence } of currentWorkflowRows(context, 'failed', owner?.key, true)) {
    if (!isPreparedBrowserFailure(occurrence.reason) || (occurrence.blockKind === 'workflow' && occurrence.container)
      || (expected && (expected.reason !== occurrence.reason || expected.reasonMessage !== occurrence.reasonMessage))
      || workflowCalledTestAncestors(occurrence.path, frame.resultContext.definition, context.frozenChildren).some(path => path.scope.length >= ownScopeLength)) continue;
    return { reason: occurrence.reason, reasonMessage: occurrence.reasonMessage };
  }
  return undefined;
}

async function prepareWorkflowBrowser(
  context: ExecutionContext,
  frame: Frame,
  browserSessionId: string,
  preparation: ReturnType<typeof selectBrowserPreparation>,
): Promise<boolean> {
  if (!preparation) return !await hasSeededBrowserPreparation(context, frame);
  if (!requiresBrowserPreparation(preparation)) return true;
  const inherit = context.dispatchedBrowserSets.get(preparation.recordId);
  if (!inherit) return false;
  const key = JSON.stringify([preparation.recordId, browserSessionId]);
  return inherit(browserSessionId, preparation.rules, (finish, read, browserSessionId) => {
    context.browserRun.rulesFinishes.set(key, { finish, read, browserSessionId });
  }, context.browserRun);
}

async function hasSeededBrowserPreparation(context: ExecutionContext, frame: Frame): Promise<boolean> {
  if (!context.seed) return false;
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(frame.resultContext.definition, context.frozenChildren);
  async function belongsToSettledTest(occurrence: WorkflowCoordinatorInvocation) {
    const tests = workflowCalledTestAncestors(occurrence.path, frame.resultContext.definition, context.frozenChildren);
    if (!tests.length) return false;
    if (tests.some(path => isTerminalWorkflowInvocationLifecycleV1(context.seed?.readSeeded(path)?.lifecycle ?? 'pending'))) return true;
    for (let key = occurrence.parentKey; key; ) {
      const row = await context.deps.store.read(key);
      if (!row) break;
      if (row.recordId !== context.browserRun.invocationId && isTerminalWorkflowInvocationLifecycleV1(row.lifecycle)
        && tests.some(path => sameStrictJsonValue(row.path, path))) return true;
      key = row.parentKey;
    }
    return false;
  }
  // The replay prefix never dispatches its Browser effects.
  for (const occurrence of context.seed?.seededInvocations() ?? []) {
    if (occurrence.lifecycle !== 'completed' || occurrence.blockKind !== 'action' || context.seed?.isMock(occurrence.recordId)) continue;
    const authored = locate(occurrence.path);
    if (authored?.block.kind === 'action' && authored.block.actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set
      && !await belongsToSettledTest(occurrence)) return true;
  }
  return false;
}

export async function hasCurrentWorkflowFailure(
  runId: string,
  store: WorkflowCoordinatorStore,
  includes?: (path: WorkflowInvocationPath) => boolean,
): Promise<boolean> {
  for await (const { occurrence } of currentWorkflowRows({ runId, deps: { store } }, 'failed')) {
    if (!includes || includes(occurrence.path)) return true;
  }
  return false;
}

async function readWorkflowPurposeFailure(context: ExecutionContext, frame: Frame, facts: WorkflowPurposeFailureFacts = {}) {
  const { thrownCode, browserFailure, ownerKey = frame.structuralKey } = facts;
  const failed = { ...browserFailure, reason: WORKFLOW_TESTS_FAILED };
  const ownsBrowser = frame.scope.length === 0 || frame.conversationOwnerKey === context.browserRun.invocationId;
  const recordedMiss = ownsBrowser && context.hasBrowserSet ? await readRecordedBrowserFailure(context, frame) : undefined;
  if (context.definition.purpose === 'test' && recordedMiss?.reason === BROWSER_REQUEST_UNANSWERED) return recordedMiss;
  if (thrownCode && !isWorkflowNotSetUpCodeV1(thrownCode)) return failed;
  const ownMiss = browserFailure ?? recordedMiss;
  let setupFailed = thrownCode !== undefined || ownMiss !== undefined;
  let reasonMessage = ownMiss?.reasonMessage;
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(frame.resultContext.definition, context.frozenChildren);
  for await (const { occurrence, insideFailedSetup } of currentWorkflowRows(context, 'failed', ownerKey)) {
    if (occurrence.blockId === '$root' || locate(occurrence.path)?.inCleanup) continue;
    if (occurrence.reason === 'navigation_failed') return facts.setupGroup ? { reason: occurrence.reason } : failed;
    if (facts.setupGroup || isWorkflowNotSetUpCodeV1(occurrence.reason)) {
      setupFailed = true;
      if (occurrence.reasonMessage !== occurrence.reason) reasonMessage ??= occurrence.reasonMessage;
    } else if (insideFailedSetup) setupFailed = true;
    else return failed;
  }
  return setupFailed ? {
    reason: ownMiss?.reason === BROWSER_REQUEST_UNANSWERED ? ownMiss.reason : WORKFLOW_NOT_SET_UP,
    ...(reasonMessage === undefined ? {} : { reasonMessage }),
  } : undefined;
}

async function hasCompletedWorkflowTest(context: ExecutionContext, frame: Frame): Promise<boolean> {
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(frame.resultContext.definition, context.frozenChildren);
  const isCheck = (row: WorkflowCoordinatorInvocation) => {
    let authored = locate(row.path);
    if (!authored || authored.inCleanup) return false;
    if (context.definition.purpose === 'suite' && authored.block.kind !== 'workflow') return false;
    if (authored.block.kind === 'group' || authored.block.kind === 'if' || authored.block.kind === 'loop'
      || authored.block.kind === 'parallel' || authored.block.kind === 'finish') return false;
    for (authored = locate(authored.parent); authored; authored = locate(authored.parent)) {
      if (authored.block.kind === 'group' && authored.block.purpose === 'setup') return false;
    }
    return true;
  };
  if (frame.structuralKey) {
    const parents = [frame.structuralKey];
    for (const parent of parents) {
      for (const member of await context.deps.store.listCurrentMembers(parent, true)) {
        if (member.lifecycle !== 'completed') continue;
        const row = await context.deps.store.readByLogicalInvocation(member.id);
        if (!row) continue;
        if (isCheck(row)) return true;
        if (row.container && row.blockKind !== 'workflow') parents.push(row.key);
      }
    }
  } else {
    for await (const { occurrence } of currentWorkflowRows(context, 'completed')) {
      if (isCheck(occurrence)) return true;
    }
  }
  return false;
}

async function readWorkflowPurposeNoWork(context: ExecutionContext, frame: Frame) {
  return await hasCompletedWorkflowTest(context, frame) ? undefined : 'no_matching_tests' as const;
}

const CAPACITY_OCCUPYING_LIFECYCLES = [
  'admitting', 'running', 'waiting_for_approval', 'needs_attention', 'cancel_requested', 'waiting_for_review', 'outcome_uncertain',
] as const satisfies readonly WorkflowInvocationLifecycleV1[];

type ParallelStepReservation = Readonly<{
  holdsTurn: (scope: WorkflowInvocationPath['scope']) => boolean;
  reserve: () => void;
  release: (scope: WorkflowInvocationPath['scope']) => void;
}>;

/** Recover the existing capacity holder before launching any sibling body. */
async function createParallelStepSemaphore(
  block: Extract<WorkflowBlock, { kind: 'parallel' | 'loop' }>,
  scope: WorkflowInvocationPath['scope'],
  context: ExecutionContext,
  recover: boolean,
): Promise<{ semaphore?: OptionalSemaphore; reservation?: ParallelStepReservation }> {
  const readEditedSequence = context.sourceKey === '$root' && !context.seed ? context.deps.store.readEditedSequence : undefined;
  const project = (ownerId: string, field: 'body' | 'then' | 'otherwise', blocks: readonly WorkflowBlock[]) =>
    readEditedSequence?.(workflowSequenceKeyV1(ownerId, field), blocks, 0)?.members.map(member => member.block) ?? blocks;
  const members = block.kind === 'parallel' ? block.branches.flatMap(branch => branch.blocks) : project(block.id, 'body', block.body);
  const marked = new Set<string>();
  const pending = [...members];
  while (pending.length > 0) {
    const member = pending.pop()!;
    if ('oneAtATime' in member && member.oneAtATime) marked.add(member.id);
    if (member.kind === 'parallel' || (member.kind === 'loop'
      && member.repetition.kind === 'items' && member.repetition.execution === 'parallel')) continue;
    for (const { blocks, path } of workflowChildLists(member)) {
      const field = path[0];
      if (member.kind === 'loop' && field === 'body' || member.kind === 'if' && (field === 'then' || field === 'otherwise')) {
        pending.push(...project(member.id, field, blocks));
      } else pending.push(...blocks);
    }
    if (member.kind === 'loop' && member.repetition.kind === 'evaluate') pending.push(member.repetition.evaluator);
  }
  if (!readEditedSequence && marked.size === 0) return {};
  const semaphore = new OptionalSemaphore(1);
  if (!recover || marked.size === 0) return { semaphore };
  const occupying = await context.deps.store.listByLifecycle({ runId: context.runId,
    lifecycles: CAPACITY_OCCUPYING_LIFECYCLES });
  for (const row of occupying) {
    if (!marked.has(row.blockId) || row.memberOrdinal === undefined || isTerminalWorkflowInvocationLifecycleV1(row.lifecycle)
      || !sameStrictJsonValue(row.path.scope.slice(0, scope.length), scope)) continue;
    const retainedScope = row.path.scope[scope.length];
    if (retainedScope?.blockId !== block.id || row.path.scope.slice(scope.length + 1).some(segment => segment.kind === 'workflow')) continue;
    const selected = await context.deps.store.readCurrent({ runId: context.runId, blockId: row.blockId,
      scope: row.path.scope, memberOrdinal: row.memberOrdinal, ...(row.parentKey ? { parentKey: row.parentKey } : {}) });
    if (selected?.key !== row.key) continue;
    const holdsTurn = (pipeline: WorkflowInvocationPath['scope']) => sameStrictJsonValue(pipeline.at(-1), retainedScope);
    return { semaphore, reservation: {
      holdsTurn,
      reserve: () => semaphore.reserve(row.key),
      release: (pipeline) => { if (holdsTurn(pipeline)) semaphore.releaseReservation(); },
    } };
  }
  return { semaphore };
}

async function orderPipelinesForRecovery<T extends Readonly<{ memberOrdinal: string; scope: WorkflowInvocationPath['scope'] }>>(
  pipelines: readonly T[],
  context: ExecutionContext,
  parentKey: string,
  frame: Frame,
  collectFailures: boolean, reservation?: ParallelStepReservation,
): Promise<readonly T[]> {
  const members = await context.deps.store.listCurrentMembers(parentKey, true);
  const current = new Map(members.map((member) => [member.memberOrdinal, member]));
  // A body is left out only with its kept result; any other one goes through its own steps again.
  const finished = new Set<string>();
  for (const member of members) {
    if (member.lifecycle === 'completed'
      && (await context.deps.store.readByLogicalInvocation(member.id))?.containerResult !== undefined) finished.add(member.memberOrdinal);
  }
  if (collectFailures && members.some((member) => member.lifecycle === 'failed')) frame.collectedFailures = true;
  const scheduled = pipelines
    .map((pipeline, sourceIndex) => ({
      pipeline,
      sourceIndex,
      lifecycle: current.get(pipeline.memberOrdinal)?.lifecycle,
    }))
    .filter(({ pipeline, lifecycle }) => !finished.has(pipeline.memberOrdinal) && !(collectFailures && lifecycle === 'failed'))
    .sort((left, right) => {
      const occupied = (lifecycle: WorkflowInvocationLifecycleV1 | undefined) => lifecycle !== undefined
        && (CAPACITY_OCCUPYING_LIFECYCLES.some((candidate) => candidate === lifecycle) || lifecycle === 'failed');
      return Number(reservation?.holdsTurn(right.pipeline.scope) === true)
        - Number(reservation?.holdsTurn(left.pipeline.scope) === true)
        || Number(occupied(right.lifecycle)) - Number(occupied(left.lifecycle)) || left.sourceIndex - right.sourceIndex;
    })
    .map(({ pipeline }) => pipeline);
  if (scheduled[0] && reservation?.holdsTurn(scheduled[0].scope)) reservation.reserve();
  return scheduled;
}

/** Both collection strategies advance admission, never a completion watermark.
 * Coalesces concurrent same-wave and in-flight-arriving advances to the highest
 * actually admitted frontier, updating committed state only after CAS succeeds. */
function createMemberFrontier(initial: number, commit: (next: number) => Promise<void>) {
  let committed = initial;
  let flushScheduled = false;
  let inFlight = false;
  let waiters: Array<{ target: number; resolve: () => void; reject: (error: unknown) => void }> = [];

  const flush = async (): Promise<void> => {
    flushScheduled = false;
    if (inFlight) return;
    inFlight = true;
    try {
      while (waiters.length > 0) {
        const batch = waiters;
        waiters = [];
        let highest = committed;
        for (const waiter of batch) {
          if (waiter.target > highest) highest = waiter.target;
        }
        if (highest <= committed) {
          for (const waiter of batch) waiter.resolve();
          continue;
        }
        try {
          await commit(highest);
          committed = highest;
          for (const waiter of batch) waiter.resolve();
        } catch (error) {
          for (const waiter of batch) waiter.reject(error);
        }
      }
    } finally {
      inFlight = false;
      if (waiters.length > 0 && !flushScheduled) {
        flushScheduled = true;
        queueMicrotask(() => { void flush(); });
      }
    }
  };

  return (next: number): Promise<void> => {
    if (next <= committed) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      waiters.push({ target: next, resolve, reject });
      if (!inFlight && !flushScheduled) {
        flushScheduled = true;
        queueMicrotask(() => { void flush(); });
      }
    });
  };
}

async function persistWaitingForCapacity(params: Readonly<{
  owner: Extract<WorkflowBlock, { kind: 'parallel' | 'loop' }>;
  source: WorkflowInvocationFrameV1['source'];
  scope: WorkflowInvocationPath['scope'];
  context: ExecutionContext;
  parentKey: string;
  memberOrdinal: string;
}>): Promise<void> {
  if (params.context.seed && !params.context.seed.shouldExecute({ blockId: params.owner.id, scope: params.scope })) return;
  const current = await params.context.deps.store.readCurrent({
    runId: params.context.runId,
    blockId: params.owner.id,
    scope: params.scope,
    parentKey: params.parentKey,
    memberOrdinal: params.memberOrdinal,
  });
  if (current) return;
  assertWorkflowAbortSignal(params.context);
  // The server's ordinary allocation CAS fences a new visibility marker too;
  // no full Run snapshot pre-read is needed before that transaction.
  const key = workflowInvocationKey({
    runId: params.context.runId,
    blockId: params.owner.id,
    scope: params.scope,
    attempt: 0,
  });
  try { await params.context.deps.store.ensureIntent({
    key,
    recordId: params.context.deps.allocateInvocationRecordId(),
    acceptedAtMs: Date.now(),
    runId: params.context.runId,
    blockId: params.owner.id,
    blockKind: params.owner.kind,
    parentKey: params.parentKey,
    memberOrdinal: params.memberOrdinal,
    path: { blockId: params.owner.id, scope: params.scope },
    attempt: 0,
    lifecycle: 'waiting_for_capacity',
    frame: { ownerBlockId: params.owner.id, source: params.source },
    container: { kind: 'body', nextBlockOrdinal: '0' },
  }); } catch (error) {
    if (await params.context.deps.store.readControl(params.context.runId) === 'running') throw error;
  }
}

async function closeWaitingAfterFailStop(params: Readonly<{
  owner: Extract<WorkflowBlock, { kind: 'parallel' | 'loop' }>;
  scope: WorkflowInvocationPath['scope'];
  context: ExecutionContext;
  parentKey: string;
  memberOrdinal: string;
  reason: string;
}>): Promise<void> {
  const current = await params.context.deps.store.readCurrent({
    runId: params.context.runId,
    blockId: params.owner.id,
    scope: params.scope,
    parentKey: params.parentKey,
    memberOrdinal: params.memberOrdinal,
  });
  if (current?.lifecycle === 'waiting_for_capacity' || current?.lifecycle === 'pending') {
    await params.context.deps.store.commitFact({
      key: current.key,
      lifecycle: 'cancelled',
      reason: params.reason,
    });
  }
}

function structuralFailureLifecycle(
  error: WorkflowLeafFailure | WorkflowInputResolutionError | WorkflowInvocationSettlementFailure | WorkflowControlBoundary,
  settlesCaughtFailures: boolean,
  abort: ReturnType<typeof classifyWorkflowAbort>,
): WorkflowInvocationLifecycleV1 {
  if (abort === 'fail_stop' || abort === 'cancelled') return 'cancelled';
  const state = error instanceof WorkflowInputResolutionError ? 'failed' : error.state;
  if (state === 'cancelled' || state === 'outcome_uncertain') return state;
  // The enclosing catcher can consume a definitive failure without retaining a retry slot for this frame.
  if (state === 'interrupted' && !(settlesCaughtFailures && error instanceof WorkflowLeafFailure && error.collectable)) {
    return 'needs_attention';
  }
  return 'failed';
}

async function readWorkflowUntilBounds(
  owner: Extract<WorkflowBlock, { kind: 'loop' }>,
  context: ExecutionContext,
  invocation: WorkflowCoordinatorInvocation | undefined,
) {
  const selection = await context.deps.store.selectDefinitionRevision?.({
    sourceKey: context.sourceKey, blockId: owner.id, invocation,
  });
  const { repetition } = selection?.settings ? projectWorkflowRunStepSettingsV1(owner, selection.settings) : owner;
  if (repetition.kind !== 'until') throw new WorkflowInputResolutionError('invalid_input');
  const { maxIterations: count, maxElapsedMs: elapsedLimit } = repetition;
  if (typeof count !== 'number' || (elapsedLimit !== undefined && typeof elapsedLimit !== 'number')) {
    throw new WorkflowInputResolutionError('invalid_input');
  }
  return { count, elapsedLimit, definitionRevision: selection?.revision };
}

async function executeBodyFrame(params: Readonly<{
  owner: Extract<WorkflowBlock, { kind: 'parallel' | 'loop' }>;
  source: WorkflowInvocationFrameV1['source'];
  blocks: readonly WorkflowBlock[];
  scope: WorkflowInvocationPath['scope'];
  frame: Frame;
  context: ExecutionContext;
  parentKey: string;
  memberOrdinal: string;
  failStopReason?: string;
  boundedIteration?: Readonly<{ index: number; loopAcceptedAtMs: number; admittedInSource: boolean }>;
  onFrameStarted?: (frameKey: string) => Promise<void>;
  afterBlocks?: (frameKey: string) => Promise<void>;
}>): Promise<'time_limit' | 'exhausted' | void> {
  if (params.context.seed && !params.context.seed.shouldExecute({ blockId: params.owner.id, scope: params.scope })) {
    await params.onFrameStarted?.(workflowInvocationKey({ runId: params.context.runId, blockId: params.owner.id, scope: params.scope, attempt: 0 }));
    return;
  }
  const initialKey = workflowInvocationKey({
    runId: params.context.runId,
    blockId: params.owner.id,
    scope: params.scope,
    attempt: 0,
  });
  const existing = await params.context.deps.store.readCurrent({
    runId: params.context.runId,
    blockId: params.owner.id,
    scope: params.scope,
    parentKey: params.parentKey,
    memberOrdinal: params.memberOrdinal,
  });
  const key = existing?.key ?? initialKey;
  params.frame.structuralKey = key;
  params.frame.blocks = params.owner.kind === 'loop' && params.owner.repetition.kind === 'evaluate'
    ? [...params.blocks, params.owner.repetition.evaluator] : params.blocks;
  params.frame.scope = params.scope;
  if (existing) {
    // On reclaim, a sibling closed by this container cannot become the cause
    // of its fail-stop. The branch that caused the stop still replays its failure.
    if (existing.lifecycle === 'cancelled' && params.failStopReason !== undefined
      && existing.reason === params.failStopReason) return;
    const failure = persistedFailure(existing, params.context.automationCause);
    if (failure) throw failure;
  }
  // Existing body frames may drain owned input during a reclaimed pause.
  // New frames and pending frames still pass the admission check below.
  const settled = existing?.lifecycle === 'completed' && existing.containerResult !== undefined;
  if (!settled) assertWorkflowAbortSignal(params.context);
  const bounded = params.boundedIteration;
  for (;;) {
    let definitionRevision: WorkflowRunDefinitionRevisionV1 | undefined;
    let admitUntilMs: number | undefined;
    if (bounded && params.owner.kind === 'loop' && params.owner.repetition.kind === 'until') {
      const bounds = await readWorkflowUntilBounds(params.owner, params.context, existing);
      const { count, elapsedLimit } = bounds;
      definitionRevision = bounds.definitionRevision;
      if (!existing && !bounded.admittedInSource && bounded.index >= count) return 'exhausted';
      if (elapsedLimit !== undefined) admitUntilMs = bounded.loopAcceptedAtMs + elapsedLimit;
      params.frame.iteration = { index: bounded.index, position: bounded.index + 1, count, stopReason: null };
    }
    if (settled) return;
    if (existing) break;
    const acceptedAtMs = Date.now();
    if (admitUntilMs !== undefined && acceptedAtMs >= admitUntilMs) return 'time_limit';
    try {
      await params.context.deps.store.ensureIntent({
        key,
        recordId: params.context.deps.allocateInvocationRecordId(),
        runId: params.context.runId,
        blockId: params.owner.id,
        blockKind: params.owner.kind,
        parentKey: params.parentKey,
        memberOrdinal: params.memberOrdinal,
        path: { blockId: params.owner.id, scope: params.scope },
        attempt: 0,
        acceptedAtMs,
        ...(definitionRevision === undefined ? {} : { definitionRevision }),
        lifecycle: 'running',
        frame: { ownerBlockId: params.owner.id, source: params.source },
        container: { kind: 'body', nextBlockOrdinal: '0' },
      });
      break;
    } catch (error) {
      if (error instanceof WorkflowStepRevisionChanged) continue;
      // A parent CAS can lose to an external pause/cancel after the
      // container-level admission check. Re-read only the canonical control
      // owner; do not retry a new row or reinterpret unrelated failures.
      await reconcileAdmissionRefusal(params.context);
      throw error;
    }
  }
  if (existing?.lifecycle === 'pending' || existing?.lifecycle === 'waiting_for_capacity') {
    assertWorkflowAbortSignal(params.context);
    await params.context.deps.store.commitFact({ key, lifecycle: 'running' });
  }
  if (workflowBodyOwnsConversation(params.owner)) {
    const body = await params.context.deps.store.read(key);
    if (!body) throw new WorkflowRuntimeInterruption();
    params.frame.conversationOwnerKey = body.recordId;
  }
  await params.onFrameStarted?.(key);
  let finalContainer: WorkflowContainerProgressV1 | undefined;
  try {
    const body = existing?.container?.kind === 'body' ? existing.container : undefined;
    const nextBlockOrdinal = body && !body.sequenceCursor ? Number(body.nextBlockOrdinal) : 0;
    await executeOrderedWorkflowSequence({
      blocks: params.blocks, start: nextBlockOrdinal, scope: params.scope, frame: params.frame, context: params.context, parentKey: key,
      key: params.source.kind === 'branch' ? workflowSequenceKeyV1(params.owner.id, 'branch', params.source.branchId)
        : workflowSequenceKeyV1(params.owner.id, 'body'),
      trailing: params.frame.blocks.slice(params.blocks.length),
      cursor: body?.sequenceCursor,
      advance: async (next, last, _block, _ordered, sequenceCursor) => {
        const container: WorkflowContainerProgressV1 = { kind: 'body', nextBlockOrdinal: String(next),
          ...(sequenceCursor && { sequenceCursor }) };
        if (!params.afterBlocks && last) finalContainer = container;
        else {
          await params.context.deps.store.commitFact({ key, lifecycle: 'running', container });
          finalContainer = undefined;
        }
      },
    });
    await params.afterBlocks?.(key);
  } catch (error) {
    if (error instanceof WorkflowLeafFailure || error instanceof WorkflowInputResolutionError || error instanceof WorkflowInvocationSettlementFailure && error.terminal || (error instanceof WorkflowControlBoundary && error.state === 'cancelled'
      && !(error instanceof WorkflowAlwaysHandoff) && classifyWorkflowAbort(params.context.signal) !== 'fail_stop')) {
      const abort = classifyWorkflowAbort(params.context.signal);
      await params.context.deps.store.commitFact({
        key,
        lifecycle: structuralFailureLifecycle(error, params.context.settlesCaughtFailures, abort),
        ...(abort === 'fail_stop' ? { reason: failStopCausalReason(params.context.signal) }
          : error instanceof WorkflowLeafFailure || error instanceof WorkflowInvocationSettlementFailure ? { reason: error.code } : {}),
      });
    }
    throw error;
  }
  await params.context.deps.store.commitContainerResult({ key, ...(finalContainer ? { container: finalContainer } : {}) });
}

async function ensureAndCommitContainer(
  block: WorkflowBlock,
  scope: WorkflowInvocationPath['scope'],
  context: ExecutionContext,
  parentKey: string | undefined,
  memberOrdinal: string,
  body: (key: string, recordId: string) => Promise<WorkflowContainerProgressV1
    | Readonly<{ container?: WorkflowContainerProgressV1; result: WorkflowJsonValue }> | void>,
  initialContainer?: WorkflowContainerProgressV1,
  keepSkipInContainer = false,
): Promise<void> {
  const initialKey = workflowInvocationKey({ runId: context.runId, blockId: block.id, scope, attempt: 0 });
  let row = await context.deps.store.readCurrent({ runId: context.runId, blockId: block.id, scope, memberOrdinal, ...(parentKey ? { parentKey } : {}) });
  const key = row?.key ?? initialKey;
  if (row?.lifecycle === 'completed' && (row.containerResult !== undefined || row.result !== undefined)) return;
  if (row) {
    if (row.lifecycle !== 'cancel_requested') {
      const failure = persistedFailure(row, context.automationCause);
      if (failure) throw failure;
    }
    if (row.lifecycle === 'superseded') {
      throw new WorkflowLeafFailure('interrupted', row.reason ?? 'retry_not_current');
    }
  }
  // An existing structural frame can contain owned input which an expired
  // pause claim must reconcile. Controls fence only allocation/new admission.
  if (!row || row.lifecycle === 'pending' || row.lifecycle === 'waiting_for_capacity') {
    assertWorkflowAbortSignal(context);
  }
  if (!row) {
    row = await context.deps.store.ensureIntent({
      key, recordId: context.deps.allocateInvocationRecordId(), acceptedAtMs: Date.now(), runId: context.runId, blockId: block.id, memberOrdinal, ...(parentKey ? { parentKey } : {}),
      path: { blockId: block.id, scope }, blockKind: block.kind, attempt: 0, lifecycle: 'running', ...(initialContainer ? { container: initialContainer } : {}),
    });
  } else if (row.lifecycle === 'waiting_for_capacity' || row.lifecycle === 'pending') {
    await context.deps.store.commitFact({ key, lifecycle: 'running', ...(initialContainer ? { container: initialContainer } : {}) });
  } else if (initialContainer && !row.container) {
    await context.deps.store.commitFact({ key, lifecycle: 'running', container: initialContainer });
  }
  try {
    const completion = await body(key, row.recordId);
    const advances = canAdvanceCompletedFrontier(block, scope, context, parentKey, memberOrdinal);
    await context.deps.store.commitContainerResult({
      key,
      ...(completion ? 'result' in completion ? completion : { container: completion } : {}),
      ...(advances ? { advanceFrontierTo: Number(memberOrdinal) + 1 } : {}),
    });
  } catch (error) {
    if (error instanceof WorkflowFinishNoWorkTermination) {
      await context.deps.store.commitFact({
        key,
        lifecycle: 'skipped',
        reason: error.skippedReason,
        ...(error.summary !== undefined ? { reasonMessage: error.summary } : {}),
      });
      if (keepSkipInContainer) return;
      throw error;
    }
    if (error instanceof WorkflowLeafFailure || error instanceof WorkflowInvocationSettlementFailure && error.terminal || (error instanceof WorkflowControlBoundary && error.state === 'cancelled'
      && !(error instanceof WorkflowAlwaysHandoff) && classifyWorkflowAbort(context.signal) !== 'fail_stop')) {
      const abort = classifyWorkflowAbort(context.signal);
      await context.deps.store.commitFact({
        key,
        lifecycle: structuralFailureLifecycle(error, context.settlesCaughtFailures, abort),
        ...(abort === 'fail_stop' ? { reason: failStopCausalReason(context.signal) }
          : error instanceof WorkflowLeafFailure || error instanceof WorkflowInvocationSettlementFailure ? { reason: error.code } : {}),
        ...(error instanceof WorkflowLeafFailure && error.reasonMessage !== undefined ? { reasonMessage: error.reasonMessage } : {}),
      });
    }
    throw error;
  }
}

async function skipWorkflowBlock(
  block: WorkflowBlock,
  scope: WorkflowInvocationPath['scope'],
  context: ExecutionContext,
  parentKey: string | undefined,
  memberOrdinal: string,
  reason: typeof FALSE_CONDITION_SKIP_REASONS[number] | 'not_selected' | 'missing_command',
  reasonMessage?: string,
): Promise<void> {
  assertWorkflowAbortSignal(context);
  const key = workflowInvocationKey({ runId: context.runId, blockId: block.id, scope, attempt: 0 });
  const advances = canAdvanceCompletedFrontier(block, scope, context, parentKey, memberOrdinal);
  const admitted = await context.deps.store.ensureIntent({
    key, recordId: context.deps.allocateInvocationRecordId(), acceptedAtMs: Date.now(), runId: context.runId,
    blockId: block.id, blockKind: block.kind, memberOrdinal, ...(parentKey ? { parentKey } : {}),
    path: { blockId: block.id, scope }, attempt: 0, lifecycle: 'skipped', reason,
    ...(reasonMessage === undefined ? {} : { reasonMessage }),
    ...(advances ? { advanceFrontierTo: Number(memberOrdinal) + 1 } : {}),
  });
  if (admitted.lifecycle !== 'skipped') {
    await context.deps.store.commitFact({
      key, lifecycle: 'skipped', reason,
      ...(reasonMessage === undefined ? {} : { reasonMessage }),
      ...(advances ? { advanceFrontierTo: Number(memberOrdinal) + 1 } : {}),
    });
  }
}

async function skipOmittedWorkflowMember(
  block: WorkflowBlock,
  scope: WorkflowInvocationPath['scope'],
  context: ExecutionContext,
  parentKey: string | undefined,
  memberOrdinal: string,
  current: WorkflowCoordinatorInvocation | undefined,
  selection?: { omitted?: boolean },
): Promise<boolean> {
  const select = context.deps.store.selectDefinitionRevision;
  const alreadySkipped = current?.lifecycle === 'skipped' && current.reason === 'not_selected';
  if (context.sourceKey !== '$root' || !select || (current && current.attempt > 0)
    || (!alreadySkipped && !isWorkflowBlockUnstarted(current))
    || !(selection ?? await select({ sourceKey: context.sourceKey, blockId: block.id, invocation: alreadySkipped ? undefined : current,
      sequenceRevision: context.structuralSequence?.revision,
      expectedDefinitionRevision: context.structuralSequence?.expectedDefinitionRevision })).omitted) return false;
  if (current && !alreadySkipped) {
    await context.deps.store.commitFact({
      key: current.key, lifecycle: 'skipped', reason: 'not_selected',
      ...(canAdvanceCompletedFrontier(block, scope, context, parentKey, memberOrdinal)
        ? { advanceFrontierTo: Number(memberOrdinal) + 1 } : {}),
    });
  }
  return true;
}

function isWorkflowBlockUnstarted(current: WorkflowCoordinatorInvocation | undefined): boolean {
  // A storage interruption can retain a skip's pending intent before its
  // skipped fact. That slot has admitted no execution or container work yet.
  return !current || ((current.lifecycle === 'pending' || current.lifecycle === 'waiting_for_capacity')
    && !current.execution && !current.container);
}

// A crossing's ordinary Automation Run Now rejoins the same manual occurrence under its durable key.
function readReplayedCheckRunNow(leaf: WorkflowActionLeafV1, row: WorkflowCoordinatorInvocation | undefined) {
  return row?.lifecycle === 'admitting' && row.execution?.kind === 'action'
    && leaf.actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID && row.execution.actionId === leaf.actionId
    && leaf.metricReaction !== undefined && row.execution.output === undefined
    && row.execution.input.checkTriggerId === undefined && row.execution.input.idempotencyKey === row.execution.actionRequestId
    ? row.execution : undefined;
}

function workflowHandlerFailure(error: unknown): WorkflowLeafFailure | undefined {
  if (error instanceof WorkflowLeafFailure && (error.state === 'failed' || error.collectable)) {
    return new WorkflowLeafFailure('failed', error.code, true, error.resultFailureReason, error.reasonMessage, error.failureCause);
  }
  if (error instanceof WorkflowInputResolutionError
    || (error instanceof WorkflowInvocationSettlementFailure && error.terminal)) {
    return new WorkflowLeafFailure('failed', error.code, true);
  }
  return undefined;
}

function isWorkflowCancellationBoundary(error: unknown): boolean {
  return (error instanceof WorkflowLeafFailure && error.state === 'cancelled')
    || (error instanceof WorkflowControlBoundary && error.state === 'cancelled');
}

function createCancelCleanupContext(context: ExecutionContext): ExecutionContext {
  const signal = stopsWorkflowOwnedWork(context.signal) ? context.deps.cleanupStop?.signal : context.signal;
  return {
    ...context,
    signal,
    inCancelCleanup: true,
  };
}

function canRunAlwaysInFrame(signal: AbortSignal | undefined): boolean {
  const abort = classifyWorkflowAbort(signal);
  return abort !== 'cancelled' && abort !== 'interrupted';
}

async function executeWorkflowHandlers(params: Readonly<{
  body: () => Promise<void>;
  context: ExecutionContext;
  onFailure?: (failure: WorkflowLeafFailure) => Promise<void>;
  always?: (handlerContext: ExecutionContext) => Promise<void>;
  onAlwaysFailure?: () => void;
  recover?: boolean;
}>): Promise<boolean> {
  let failure: WorkflowLeafFailure | undefined;
  let terminalControl: unknown;
  let cancelCleanup = false;
  try {
    await params.body();
  } catch (error) {
    failure = workflowHandlerFailure(error);
    if (failure) {
      if (!params.onFailure && !params.always) throw error;
    } else if (isWorkflowCancellationBoundary(error)) {
      if (error instanceof WorkflowAlwaysHandoff || !params.always || !canRunAlwaysInFrame(params.context.signal)) throw error;
      terminalControl = error;
      cancelCleanup = true;
    } else if (error instanceof WorkflowFinishNoWorkTermination) {
      if (!params.always) throw error;
      terminalControl = error;
    } else {
      throw error;
    }
  }
  let recovered = false;
  const settleHandler = async (handler: () => Promise<void>, handlerContext: ExecutionContext, onSecondaryFailure?: () => void) => {
    assertWorkflowAbortSignal(handlerContext);
    try {
      await handler();
      return true;
    } catch (error) {
      if (error instanceof WorkflowFinishNoWorkTermination && (failure || terminalControl !== undefined)) return false;
      const handlerFailure = workflowHandlerFailure(error);
      if (!handlerFailure) throw error;
      if (onSecondaryFailure) {
        onSecondaryFailure();
        return false;
      }
      if (terminalControl instanceof WorkflowFinishNoWorkTermination && terminalControl.skippedReason === 'unchanged') {
        throw handlerFailure;
      }
      if (!failure && terminalControl === undefined) failure = handlerFailure;
      return false;
    }
  };
  if (params.onFailure && failure) {
    try {
      recovered = await settleHandler(() => params.onFailure!(failure!), params.context) && params.recover === true;
      if (recovered) failure = undefined;
    } catch (error) {
      if (error instanceof WorkflowAlwaysHandoff || !isWorkflowCancellationBoundary(error)
        || !params.always || !canRunAlwaysInFrame(params.context.signal)) throw error;
      terminalControl = error;
      cancelCleanup = true;
    }
  }
  if (params.always) {
    const cleanupContext = cancelCleanup ? createCancelCleanupContext(params.context) : params.context;
    const alwaysContext: ExecutionContext = { ...cleanupContext, inAlwaysHandler: true };
    const signal = alwaysContext.signal;
    if (alwaysContext.inCancelCleanup || alwaysContext.alwaysAdmissionSignal || !signal || signal.aborted) {
      await settleHandler(() => params.always!(alwaysContext), alwaysContext, params.onAlwaysFailure);
    } else {
      const controller = new AbortController();
      using listener = addAbortListener(signal, () => {
        if (classifyWorkflowAbort(signal) !== 'cancelled') controller.abort(signal.reason);
      });
      const storageSignal = alwaysContext.deps.storageSignal;
      const handlerContext = {
        ...alwaysContext,
        signal: storageSignal && storageSignal !== signal ? AbortSignal.any([controller.signal, storageSignal]) : controller.signal,
        alwaysAdmissionSignal: signal,
      };
      await settleHandler(() => params.always!(handlerContext), handlerContext, params.onAlwaysFailure);
    }
  }
  if (terminalControl !== undefined) throw terminalControl;
  if (failure) throw failure;
  return recovered;
}

async function executeWorkflowHandlerBlocks(
  blocks: readonly WorkflowBlock[], start: number, end: number, frame: Frame, context: ExecutionContext, parentKey?: string,
): Promise<void> {
  const handlerFrame: Frame = { ...frame, readsPriorOutcomes: true };
  for (let index = start; index < end; index++) {
    await executeSequenceBlock(blocks, index, frame.scope, handlerFrame, { ...context, inWorkflowHandler: true }, parentKey);
  }
  if (handlerFrame.collectedFailures) frame.collectedFailures = true;
}

async function executeWorkflowBody(frame: Frame, context: ExecutionContext, body: () => Promise<void>) {
  const { definition } = context;
  const failureStart = () => readWorkflowMemberPositionV1(frame, workflowRootHandlerStartV1(definition, 'onRunFailure'));
  const alwaysStart = () => definition.alwaysAtEnd?.length
    ? readWorkflowMemberPositionV1(frame, workflowRootHandlerStartV1(definition, 'alwaysAtEnd')) : frame.blocks.length;
  await executeWorkflowHandlers({
    body, context,
    ...(definition.purpose ? { onAlwaysFailure: () => { frame.collectedFailures = true; } } : {}),
    ...(definition.onRunFailure?.length ? { onFailure: () =>
      executeWorkflowHandlerBlocks(frame.blocks, failureStart(), alwaysStart(), frame, context, frame.structuralKey) } : {}),
    ...(definition.alwaysAtEnd?.length ? { always: (handlerContext) =>
      executeWorkflowHandlerBlocks(frame.blocks, alwaysStart(), frame.blocks.length, frame, handlerContext, frame.structuralKey) } : {}),
  });
}

function isInWorkflowSuiteSetup(frame: Frame, context: ExecutionContext, path: WorkflowCoordinatorInvocation['path']): boolean {
  if (context.definition.purpose === undefined) return false;
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(frame.resultContext.definition, context.frozenChildren);
  let authored = locate(path);
  while (authored && !authored.inCleanup) {
    if (authored.block.kind === 'group' && authored.block.purpose === 'setup') return true;
    authored = locate(authored.parent);
  }
  return false;
}

function readWorkflowActionTarget(actionId: string, input: Record<string, WorkflowJsonValue>) {
  const wrapped = actionId === 'action.invoke' ? PluginContributionIdentityV1Schema.safeParse(input.action) : null;
  return wrapped?.success ? wrapped.data : parseQualifiedPluginActionId(actionId) ?? undefined;
}

async function retainedBranchRemovalMessage(
  context: ExecutionContext,
  actionId: string,
  input: Record<string, WorkflowJsonValue>,
) {
  const remove = actionId === 'action.invoke' ? input.input : input;
  if (!isWorkflowJsonObject(remove)) return;
  const reference = DeploymentDataCreationReferenceV1Schema.safeParse(remove.correlation);
  if (!reference.success || reference.data.runId !== context.runId) return;

  const creation = await context.deps.store.readByLogicalInvocation(reference.data.invocationId);
  if (creation?.runId !== context.runId || creation.execution?.kind !== 'action') return;
  const captured = WorkflowDataCreationResultSchema.safeParse(creation.execution.output);
  if (!captured.success) return;
  const branchId = captured.data.providerIdentity.providerEnvironment;
  if (typeof branchId !== 'string' || (remove.branchId !== undefined && remove.branchId !== branchId)) return;
  const target = readWorkflowActionTarget(actionId, input);
  if (target?.pluginId !== captured.data.deleteAction.pluginId
    || target.localId !== captured.data.deleteAction.localId) return;

  const authored = creation.execution.actionId === 'action.invoke' ? creation.execution.input.input : creation.execution.input;
  const name = isWorkflowJsonObject(authored) && typeof authored.name === 'string' ? authored.name : undefined;
  const branch = name ? `${name} (${branchId})` : branchId;
  return `Database branch ${branch} wasn’t removed. Delete it at the provider if it is still there.`;
}

export function projectStoppedBranchCreation(
  execution: Extract<WorkflowCoordinatorInvocation['execution'], { kind: 'action' }>,
  completed?: Awaited<ReturnType<typeof resumeActionCompletionV1>>,
) {
  const output = completed?.value;
  const result = isWorkflowJsonObject(output) ? output : undefined;
  const details = isWorkflowJsonObject(result?.details) ? result.details : undefined;
  const branchId = typeof result?.branchId === 'string' ? result.branchId : details?.branchId;
  const input = execution.actionId === 'action.invoke' ? execution.input.input : execution.input;
  const { parentBranchRef, providerIdentity } = isWorkflowJsonObject(input) ? input : {};
  const projectId = execution.deploymentBranchProjectId ?? (isWorkflowJsonObject(parentBranchRef) && typeof parentBranchRef.providerProjectId === 'string'
    ? parentBranchRef.providerProjectId
    : isWorkflowJsonObject(providerIdentity) ? providerIdentity.providerResourceId : undefined);
  const branch = typeof branchId === 'string' ? `Database branch ${branchId}` : 'A database branch';
  const project = typeof branchId !== 'string' && typeof projectId === 'string' ? ` in Neon project ${projectId}` : '';
  return {
    reason: 'outcome_unknown',
    reasonMessage: `${branch} may still exist${project} because creation did not confirm its outcome.`,
    ...(output === undefined ? {} : { result: output }),
  };
}

/**
 * Follow the admitted structure and enter only authored cleanup. The same
 * handler executor supplies the occurrence identities and rejoins leaf facts.
 */
async function unwindCancelledWorkflow(frame: Frame, context: ExecutionContext): Promise<string | undefined> {
  let originalFailure: string | undefined;
  let cleanupFailure: string | undefined;
  const runCleanup = async (execute: () => Promise<void>) => {
    try {
      await execute();
    } catch (error) {
      if (error instanceof WorkflowFinishNoWorkTermination) return;
      const failure = workflowHandlerFailure(error);
      if (!failure) throw error;
      cleanupFailure ??= failure.code;
    }
  };

  const withCursor = (frame: Frame, context: ExecutionContext, key: string, cursor: WorkflowRunSequenceCursorV1 | undefined,
    bodyLength = frame.blocks.length): Frame => {
    if (!cursor) return frame;
    const edited = context.deps.store.readEditedSequence?.(key, frame.blocks.slice(0, bodyLength), 0);
    if (!edited) throw new Error('workflow_storage_response_invalid');
    const byId = new Map(edited.members.map(member => [member.block.id, member]));
    const ordered = [...cursor.passed, ...cursor.ahead].map(id => byId.get(id)!);
    const trailing = frame.blocks.slice(bodyLength);
    return { ...frame, blocks: [...ordered.map(member => member.block), ...trailing],
      memberSlots: [...ordered.map(member => member.slot), ...trailing.map((_, index) => bodyLength + index)] };
  };

  const visit = async (blocks: readonly WorkflowBlock[], start: number, end: number, frame: Frame, context: ExecutionContext) => {
    for (let index = start; index < end; index++) {
      const block = blocks[index]!;
      const slot = readWorkflowMemberSlotV1(frame, index);
      const row = await context.deps.store.readCurrent({ runId: context.runId, blockId: block.id,
        scope: frame.scope, parentKey: frame.structuralKey, memberOrdinal: String(slot) });
      if (!row || row.lifecycle === 'skipped' || row.lifecycle === 'completed') continue;
      if (row.lifecycle === 'failed') originalFailure ??= row.reason ?? 'failed';
      if (row.lifecycle === 'cancel_requested' && row.execution?.kind === 'action'
        && row.execution.output === undefined && isInWorkflowSuiteSetup(frame, context, row.path)) {
        const target = readWorkflowActionTarget(row.execution.actionId, row.execution.input);
        if (target && await context.deps.action?.prepareResultCapture?.(formatQualifiedPluginActionId(target))) {
          await context.deps.store.commitFact({ key: row.key, lifecycle: 'cancelled',
            execution: row.execution, ...projectStoppedBranchCreation(row.execution) });
        }
      }

      const nested = { ...childFrame(frame, slot), structuralKey: row.key };
      if (block.kind === 'group') {
        nested.blocks = workflowGroupInvocationBlocksV1(block);
        await visit(nested.blocks, 0, block.body.length, nested, context);
        await runCleanup(() => executeWorkflowHandlerBlocks(nested.blocks, block.body.length, nested.blocks.length, nested, context, row.key));
      } else if (block.kind === 'if' && row.container?.kind === 'if') {
        const { selected, sequenceCursor } = row.container;
        nested.blocks = block[selected];
        const selectedFrame = withCursor(nested, context, workflowSequenceKeyV1(block.id, selected), sequenceCursor);
        await visit(selectedFrame.blocks, 0, selectedFrame.blocks.length, selectedFrame, context);
      } else if (block.kind === 'parallel' || block.kind === 'loop') {
        const members = await context.deps.store.listCurrentMembers(row.key);
        const loop = row.container?.kind === 'loop' ? row.container : undefined;
        const items = loop?.mode === 'items' && members.length > 0
          ? await resolveSelectedLoopSource(loop.source, frame, context) : undefined;
        for (const member of members) {
          if (member.lifecycle === 'completed' || member.lifecycle === 'skipped') continue;
          const body = await context.deps.store.readByLogicalInvocation(member.id);
          if (!body?.frame || body.container?.kind !== 'body') continue;
          const ordinal = Number(member.memberOrdinal);
          const bodyFrame = childFrame(frame, slot);
          bodyFrame.scope = body.path.scope;
          bodyFrame.structuralKey = body.key;
          if (workflowBodyOwnsConversation(block)) bodyFrame.conversationOwnerKey = body.recordId;
          let sequenceKey: string;
          let bodyLength: number;
          if (block.kind === 'parallel') {
            const branch = block.branches[ordinal]!;
            bodyFrame.blocks = blocksOf(branch);
            sequenceKey = workflowSequenceKeyV1(block.id, 'branch', branch.id);
            bodyLength = bodyFrame.blocks.length;
          } else {
            const repetition = block.repetition;
            sequenceKey = workflowSequenceKeyV1(block.id, 'body');
            bodyLength = block.body.length;
            const count = loop?.mode === 'items' ? Number(loop.itemCount) : loop?.mode === 'count' ? Number(loop.count)
              : Number(repetition.kind === 'evaluate' ? repetition.maxIterations : 0);
            bodyFrame.iteration = { index: ordinal, position: ordinal + 1, count, stopReason: null };
            if (Array.isArray(items)) bodyFrame.item = { ...bodyFrame.iteration, value: items[ordinal]! };
            bodyFrame.loop = repetition.kind === 'items'
              ? { blockId: block.id, kind: 'items', execution: repetition.execution, ownerKey: row.key, index: ordinal }
              : { blockId: block.id, kind: repetition.kind, ownerKey: row.key, index: ordinal };
            bodyFrame.blocks = repetition.kind === 'evaluate' ? [...block.body, repetition.evaluator] : block.body;
          }
          const selectedFrame = withCursor(bodyFrame, context, sequenceKey, body.container.sequenceCursor, bodyLength);
          await visit(selectedFrame.blocks, 0, selectedFrame.blocks.length, selectedFrame, context);
        }
      } else if (block.kind === 'workflow' && row.container?.kind === 'body') {
        const childRef = context.materializedLeaves.find(leaf => leaf.kind === 'workflow'
          && leaf.sourceKey === context.sourceKey && leaf.blockId === block.id)?.childRef;
        const authoredChild = childRef ? context.frozenChildren[childRef] : undefined;
        const { frameInputs, frameProjectWorkspace } = row.container;
        if (childRef && authoredChild && frameInputs && frameProjectWorkspace?.descriptor) {
          const child = freezeWorkflowLoopLimitsV1(authoredChild, frameInputs);
          if (!child) throw new WorkflowInputResolutionError('invalid_input');
          const childFrame: Frame = { scopeRunId: context.runId, structuralKey: row.key, conversationOwnerKey: row.recordId,
            resultContext: frame.resultContext, blocks: workflowDefinitionInvocationBlocksV1(child),
            scope: [...frame.scope, { kind: 'workflow', blockId: block.id }], collectedFailures: false };
          const childContext: ExecutionContext = { ...context, definition: child, authoredDefinition: authoredChild, inputs: frameInputs,
            workSuggestionReadActions: readWorkSuggestionActionBindings(authoredChild),
            sourceKey: childRef, rootOwnerKey: row.recordId, projectWorkspace: { descriptor: frameProjectWorkspace.descriptor,
              ...(frameProjectWorkspace.creationIntent ? { creationIntent: frameProjectWorkspace.creationIntent } : {}) } };
          await visitWorkflow(childFrame, childContext);
        }
      }
      if ('onFailure' in block && block.onFailure?.steps?.length) {
        const handlers = block.onFailure.steps;
        await visit(handlers, 0, handlers.length, { ...stepFailureHandlerFrame(frame, slot, row, handlers), readsPriorOutcomes: true }, context);
      }
    }
  };

  async function visitWorkflow(frame: Frame, context: ExecutionContext) {
    const { definition } = context;
    const cursor = context.sourceKey === '$root' ? (await context.deps.store.readFrontier()).sequenceCursor : undefined;
    const selectedFrame = withCursor(frame, context, workflowSequenceKeyV1('$root', 'body'), cursor, definition.blocks.length);
    const failureEnd = selectedFrame.blocks.length - (definition.alwaysAtEnd?.length ?? 0);
    await visit(selectedFrame.blocks, 0, failureEnd, selectedFrame, context);
    await runCleanup(() => executeWorkflowHandlerBlocks(selectedFrame.blocks, failureEnd, selectedFrame.blocks.length,
      selectedFrame, context, selectedFrame.structuralKey));
  }

  await visitWorkflow(frame, createCancelCleanupContext(context));
  return originalFailure ?? cleanupFailure;
}

function stepFailureHandlerFrame(
  parent: Frame, enclosingOrdinal: number, failed: WorkflowCoordinatorInvocation, blocks: readonly WorkflowBlock[], fallbackCode?: string,
): Frame {
  return { ...childFrame(parent, enclosingOrdinal), scope: failed.path.scope, blocks, structuralKey: failed.key,
    stepFailure: { reason: failed.reason ?? fallbackCode, failureCause: failed.failureCause } };
}

async function executeBlockWithFailureHandler(
  block: WorkflowBlock,
  scope: WorkflowInvocationPath['scope'], frame: Frame, context: ExecutionContext,
  parentKey: string | undefined, memberOrdinal: string, body: (bodyContext: ExecutionContext) => Promise<void>,
): Promise<boolean> {
  const isLeaf = block.kind === 'step' || block.kind === 'action' || block.kind === 'code'
    || block.kind === 'wait' || block.kind === 'workflow';
  const handler = isLeaf ? block.onFailure : undefined;
  const recordInputFailure = (failure: Parameters<typeof recordFailedLeaf>[5], error?: WorkflowInputResolutionError) =>
    recordFailedLeaf(block, scope, context, parentKey, memberOrdinal, failure, error, frame);
  const settleInput = async (bodyContext = context) => {
    try {
      await body(bodyContext);
    } catch (error) {
      if (error instanceof WorkflowInputResolutionError) {
        const failure = { reason: error.code };
        if (error.code === 'referenced_step_did_not_run') {
          throw await recordInputFailure({ ...failure, reasonMessage: 'Referenced step did not run.' });
        }
        // Keep the existing settlement for an invalid leaf condition.
        const preStartError = isLeaf && error.code === 'invalid_condition' ? undefined : error;
        throw await recordInputFailure(failure, preStartError);
      }
      if (bodyContext.definition.purpose && !bodyContext.signal?.aborted) {
        const refusal = parseActionExecuteFailure(error);
        if (refusal && isWorkflowNotSetUpCodeV1(refusal.errorCode)) {
          throw await recordInputFailure({ reason: refusal.errorCode, reasonMessage: refusal.error, failureCause: projectActionFailureCauseV1(error) });
        }
        if (error instanceof WorkflowLeafFailure) {
          if (error.state === 'interrupted' && isWorkflowNotSetUpCodeV1(error.code)) {
            throw await recordInputFailure({ reason: error.code });
          }
          const failure = workflowHandlerFailure(error);
          if (failure) throw failure;
        }
      }
      if (!isLeaf || !context.deps.cannotBeContinued || context.signal?.aborted || isWorkflowPersonStopHold(error)) throw error;
      if (error instanceof WorkflowLeafFailure) {
        if (error.state !== 'interrupted') throw error;
        throw await recordInputFailure({ reason: error.code, ...(error.code === SAVED_CONTENT_AUTHORSHIP_REQUIRED
            ? { reasonMessage: error.reasonMessage, failureCause: error.failureCause } : {}) });
      }
      const refusal = parseActionExecuteFailure(error);
      if (!refusal) throw error;
      throw await recordInputFailure({ reason: refusal.errorCode, reasonMessage: refusal.error, failureCause: projectActionFailureCauseV1(error) });
    }
  };
  if (!handler) {
    await settleInput();
    return false;
  }
  const recovered = await executeWorkflowHandlers({
    body: () => settleInput(handler.then === 'continue' ? { ...context, settlesCaughtFailures: true } : context),
    context, recover: handler.then === 'continue',
    onFailure: async (failure) => {
      if (!handler.steps?.length) return;
      const failed = await context.deps.store.readCurrent({ runId: context.runId, blockId: block.id, scope,
        memberOrdinal, ...(parentKey ? { parentKey } : {}) });
      if (!failed) throw new WorkflowRuntimeInterruption();
      const handlerFrame = stepFailureHandlerFrame(frame, Number(memberOrdinal), failed, handler.steps, failure.code);
      await executeWorkflowHandlerBlocks(handler.steps, 0, handler.steps.length, handlerFrame, context, failed.key);
    },
  });
  if (recovered) frame.collectedFailures = true;
  return recovered;
}

/** Retain the split assignment even if building the Session input failed. */
async function readFailedSplitReviewInput(
  block: WorkflowBlock, frame: Frame, context: ExecutionContext,
): Promise<WorkflowAuthoredInputV1 | undefined> {
  if (block.kind !== 'step' || !readReviewTryItStepPlacementV1(block.id)) return undefined;
  const [prepare, marker, plan] = block.input;
  if (!prepare || marker?.kind !== 'literal') return undefined;
  const selection = ReviewSessionInputV1Schema.safeParse(marker.value);
  if (!selection.success || (!selection.data.targetId && !selection.data.planTryIt)) return undefined;
  const runtime = createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext,
    undefined, context.deps.serverId);
  const readAvailable = async (reference: WorkflowValueReference) => {
    try {
      return await resolveWorkflowValueReference(reference, runtime);
    } catch (error) {
      if (!(error instanceof WorkflowInputResolutionError)) throw error;
      return undefined;
    }
  };
  const prepared = await readAvailable(prepare);
  if (prepared === undefined) return undefined;
  const input = [prepared, marker.value];
  if (plan?.kind === 'result' && plan.producer.blockId === reviewTryItPlannerStepIdV1(selection.data.reviewerId)) {
    const planned = await readAvailable(plan);
    if (planned !== undefined) input.push(planned);
  }
  return { document: block.document, input };
}

/** A reason that the step already has stays: it is the Agent's or the Action's own. */
async function recordFailedLeaf(
  block: WorkflowBlock, scope: WorkflowInvocationPath['scope'], context: ExecutionContext,
  parentKey: string | undefined, memberOrdinal: string, failure: Pick<Parameters<WorkflowCoordinatorStore['commitFact']>[0], 'reasonMessage' | 'failureCause'> & Readonly<{ reason: string }>,
  preStartError?: WorkflowInputResolutionError, frame?: Frame,
): Promise<WorkflowLeafFailure> {
  const coordinates = { runId: context.runId, blockId: block.id, scope, memberOrdinal, ...(parentKey ? { parentKey } : {}) };
  let row = await context.deps.store.readCurrent(coordinates);
  if (preStartError && !isWorkflowBlockUnstarted(row)) throw preStartError;
  if (!row || preStartError) assertWorkflowAbortSignal(context);
  while (!row) {
    const definitionRevision = block.kind === 'step' || block.kind === 'action'
      ? context.selectedDefinitionRevision ?? (await context.deps.store.selectDefinitionRevision?.({
        sourceKey: context.sourceKey, blockId: block.id, invocation: row,
        sequenceRevision: context.structuralSequence?.revision,
      }))?.revision : block.kind === 'wait' || block.kind === 'code' ? context.structuralSequence?.revision : undefined;
    try {
      row = await context.deps.store.ensureIntent({ ...coordinates,
        key: workflowInvocationKey({ runId: context.runId, blockId: block.id, scope, attempt: 0 }),
        recordId: context.deps.allocateInvocationRecordId(), acceptedAtMs: Date.now(),
        blockKind: block.kind, path: { blockId: block.id, scope }, attempt: 0, lifecycle: 'pending',
        ...(definitionRevision === undefined ? {} : { definitionRevision, ...(context.structuralSequence && {
            expectedDefinitionRevision: context.structuralSequence.expectedDefinitionRevision,
          }) }) });
    } catch (error) {
      if (!(error instanceof WorkflowStepRevisionChanged) || context.selectedDefinitionRevision !== undefined || context.structuralSequence) throw error;
      row = await context.deps.store.readCurrent(coordinates);
      assertWorkflowAbortSignal(context);
    }
  }
  if (!isTerminalWorkflowInvocationLifecycleV1(row.lifecycle)) {
    const input = !row.input && frame ? await readFailedSplitReviewInput(block, frame, context) : undefined;
    await context.deps.store.commitFact({ key: row.key, lifecycle: 'failed', ...failure, ...(input ? { input } : {}) });
  }
  if (failure.reason === WORKFLOW_NOT_SET_UP) {
    readSuiteTestFilmSink(context, parentKey, block.id)?.({ invocationId: row.recordId, fullyPassed: false });
  }
  return new WorkflowLeafFailure('failed', failure.reason, true, undefined, failure.reasonMessage, failure.failureCause);
}

function runsAfterWorkflowFailure(block: WorkflowBlock | undefined): boolean {
  return block?.runWhen === 'failure' || block?.runWhen === 'always';
}

function isWorkflowTestExcluded(blockId: string, scope: WorkflowInvocationPath['scope'], context: ExecutionContext): boolean {
  const selectedScopes = context.sourceKey === '$root' ? context.selectedTestScopes?.get(blockId) : undefined;
  return selectedScopes ? !selectedScopes.some(selected => sameStrictJsonValue(selected, scope)) : false;
}

/** The frame advances its saved order after each member returns. */
async function executeOrderedWorkflowSequence(params: Readonly<{
  blocks: readonly WorkflowBlock[];
  start: number;
  key: string;
  scope: WorkflowInvocationPath['scope'];
  frame: Frame;
  context: ExecutionContext;
  parentKey?: string;
  trailing?: readonly WorkflowBlock[];
  cursor?: WorkflowRunSequenceCursorV1;
  advance: (next: number, last: boolean, block?: WorkflowBlock, ordered?: true, cursor?: WorkflowRunSequenceCursorV1) => Promise<void>;
}>) {
  const { blocks, scope, frame, context, parentKey } = params;
  let next = params.start;
  let legacyPassedSlot: number | undefined;
  let cursor = params.cursor;
  const readEdited = () => context.sourceKey === '$root' && !context.seed
    ? context.deps.store.readEditedSequence?.(params.key, blocks, 0) : undefined;
  for (;;) {
    const edited = readEdited();
    const hasNewOrder = () => readEdited()?.revision !== edited?.revision;
    if (!edited) {
      const block = blocks[next];
      if (!block) return;
      try {
        await executeSequenceBlock(blocks, next, scope, frame, context, parentKey, undefined, undefined, hasNewOrder);
      } catch (error) {
        if (error instanceof WorkflowStepRevisionChanged && hasNewOrder()) continue;
        throw error;
      }
      legacyPassedSlot = next;
      next++;
      await params.advance(next, next === blocks.length, block);
      continue;
    }
    const { members, edits } = edited;
    const owner = parentKey ?? workflowInvocationKey({ runId: context.runId, blockId: '$root', scope: [], attempt: 0 });
    const retained = new Map((await context.deps.store.listCurrentMembers(owner))
      .map(row => [Number(row.memberOrdinal), row]));
    let usable: number;
    let visible;
    let index: number;
    let reopened = false;
    if (edited.firstMove !== undefined) {
      const byId = new Map(members.map(member => [member.block.id, member]));
      const held = new Set<number>();
      if (!cursor || Number(cursor.revision) !== edited.revision) {
        for (const [slot, row] of retained) {
          if (isTerminalWorkflowInvocationLifecycleV1(row.lifecycle)) continue;
          const member = members.find(candidate => candidate.slot === slot);
          if (!member) continue;
          const current = await context.deps.store.readCurrent({ runId: context.runId, blockId: member.block.id,
            scope, parentKey, memberOrdinal: String(slot) });
          if (current && (current.attempt > 0 || !isWorkflowBlockUnstarted(current)
            || readPinnedWorkflowStepRevision(current) !== undefined)) held.add(slot);
        }
      }
      const selected = selectWorkflowRunSequenceCursorV1(edited, {
        cursor: cursor ?? initializeWorkflowRunSequenceCursorV1(edited, retained, held, next, legacyPassedSlot), retained, held,
      });
      const updated = { revision: encodeWorkflowRunDefinitionRevisionV1(selected.revision),
        passed: selected.passed, ahead: selected.ahead };
      if (!sameStrictJsonValue(cursor, updated)) {
        const omissionContext = { ...context, structuralSequence: {
          revision: updated.revision, expectedDefinitionRevision: encodeWorkflowRunDefinitionRevisionV1(edited.revision),
        } };
        for (const edit of edits) {
          if (edit.revision <= Number(cursor?.revision ?? 0) || edit.revision > selected.revision) continue;
          for (const omitted of edit.sequence.omitted) {
            const index = retained.get(omitted.slot);
            if (!index || isTerminalWorkflowInvocationLifecycleV1(index.lifecycle)) continue;
            const block = byId.get(omitted.blockId)!.block;
            const memberOrdinal = String(omitted.slot);
            const row = await context.deps.store.readCurrent({ runId: context.runId, blockId: block.id, scope, parentKey, memberOrdinal });
            if (row) await skipOmittedWorkflowMember(block, scope, omissionContext, parentKey, memberOrdinal, row, { omitted: true });
          }
        }
        await params.advance(next, false, undefined, true, updated);
        cursor = updated;
      }
      usable = selected.revision;
      const retry = selected.reopened[0];
      reopened = retry !== undefined;
      index = retry === undefined ? selected.passed.length : selected.passed.indexOf(retry);
      visible = [...selected.passed, ...selected.ahead].map(id => byId.get(id)!);
    } else {
      const passed = readWorkflowRunLegacySequenceBoundaryV1(members, retained, next, legacyPassedSlot);
      usable = selectWorkflowRunSequenceRevisionV1(edited, passed, retained).revision;
      visible = members.filter((member, position) => retained.has(member.slot)
        || position > passed && member.introducedAt <= usable);
      const positions = new Map(members.map((member, position) => [member.slot, position]));
      index = visible.findIndex(member => positions.get(member.slot)! > passed);
    }
    const slots = visible.map(member => member.slot);
    const sequence = visible.map(member => member.block);
    const oldExtras = params.trailing ?? (parentKey === undefined
      ? workflowDefinitionInvocationBlocksV1(context.definition).slice(blocks.length) : []);
    const frameBlocks = [...sequence, ...oldExtras];
    frame.blocks = frameBlocks;
    frame.memberSlots = [...slots, ...oldExtras.map((_, position) => blocks.length + position)];
    const selected = visible[index];
    if (!selected) return;
    if (selected.block.kind === 'step' || selected.block.kind === 'wait') {
      const row = retained.has(selected.slot) ? await context.deps.store.readCurrent({ runId: context.runId,
        blockId: selected.block.id, scope, parentKey, memberOrdinal: String(selected.slot) }) : undefined;
      const revision = Number(readPinnedWorkflowStepRevision(row) ?? usable);
      const append = edits.filter(edit => edit.revision <= revision).flatMap(({ sequence }) =>
        sequence.appendedInputs?.find(change => change.blockId === selected.block.id)?.inputs ?? []);
      if (append.length) {
        const block = { ...selected.block, input: [...selected.block.input ?? [], ...append] };
        sequence[index] = block;
        frameBlocks[index] = block;
      }
    }
    try {
      await executeSequenceBlock(sequence, index, scope, frame, {
        ...context, structuralSequence: {
          revision: encodeWorkflowRunDefinitionRevisionV1(usable),
          expectedDefinitionRevision: encodeWorkflowRunDefinitionRevisionV1(edited.revision),
        },
      }, parentKey, undefined, undefined, hasNewOrder, cursor && (reopened ? 'reopened' : 'cursor'));
    } catch (error) {
      if (error instanceof WorkflowStepRevisionChanged) continue;
      throw error;
    }
    if (reopened) continue;
    if (cursor) {
      cursor = { ...cursor, passed: [...cursor.passed, selected.block.id], ahead: cursor.ahead.slice(1) };
      next = selected.slot + 1;
    } else {
      legacyPassedSlot = selected.slot;
      next = slots[index + 1] ?? Math.max(blocks.length, ...members.map(member => member.slot + 1));
    }
    await params.advance(next, index === sequence.length - 1, selected.block, true, cursor);
  }
}

/** One status predicate and failure progression for every ordered Workflow list. */
async function executeSequenceBlock(
  blocks: readonly WorkflowBlock[],
  index: number,
  scope: WorkflowInvocationPath['scope'],
  frame: Frame,
  context: ExecutionContext,
  parentKey?: string,
  readSupplementalInputValues?: () => Promise<readonly WorkflowJsonValue[]>,
  excludedTest?: boolean,
  hasNewOrder?: () => boolean,
  order?: 'cursor' | 'reopened',
): Promise<void> {
  if (classifyWorkflowAbort(context.alwaysAdmissionSignal) === 'cancelled') throw new WorkflowAlwaysHandoff();
  const block = readWorkflowSequenceMemberV1(blocks, index)!;
  const slot = (position: number) => String(frame.memberSlots?.[position] ?? position);
  const path = { blockId: block.id, scope };
  const reused = context.seed !== undefined && !context.seed.shouldExecute(path);
  let restoresOutcome = false;
  if (context.seed && reused) {
    assertWorkflowAbortSignal(context);
    const prior = context.seed.kind === 'replay' && !context.inCancelCleanup ? context.seed.readSeeded(path) : undefined;
    if (!prior) return;
    if (prior.lifecycle === 'cancelled') {
      const failure = persistedFailure(prior, context.automationCause);
      if (failure?.state === 'cancelled') throw failure;
    }
    restoresOutcome = prior.lifecycle === 'failed' || prior.lifecycle === 'skipped'
      || (prior.lifecycle === 'completed' && block.kind === 'finish');
    if (!restoresOutcome && block.runWhen !== 'always') return;
    // Earlier control outcomes still decide what follows them. Read them and their handlers
    // from the same seed rows so a recovered failure does not count as one of this Run.
    context = { ...context, deps: { ...context.deps, store: context.seed.results } };
    frame = { ...frame };
  }
  const isSelectedTest = context.seed?.kind === 'test_step' && context.seed.classify(path) === 'selected';
  const coordinate = { runId: context.runId, scope, ...(parentKey ? { parentKey } : {}) };
  const [current, supplementalInputValues] = await Promise.all([
    context.deps.store.readCurrent({ ...coordinate, blockId: block.id, memberOrdinal: slot(index) }),
    readSupplementalInputValues?.(),
  ]);
  let omitted = await skipOmittedWorkflowMember(block, scope, context, parentKey, slot(index), current);
  const markOmitted = () => { omitted = true; };
  const outcomes = context.seed?.kind === 'replay' && !context.inCancelCleanup ? context.seed.results : context.deps.store;
  const readNeighbor = async (position: number, direction: -1 | 1) => {
    const select = !order && context.sourceKey === '$root' ? context.deps.store.selectDefinitionRevision : undefined;
    for (let ordinal = position + direction; ; ordinal += direction) {
      const member = readWorkflowSequenceMemberV1(blocks, ordinal);
      if (!member) return undefined;
      const address = { ...coordinate, blockId: member.id, memberOrdinal: slot(ordinal) };
      if (!select || !(await select({ sourceKey: context.sourceKey, blockId: member.id, invocation: undefined,
        sequenceRevision: context.structuralSequence?.revision })).omitted) {
        return { block: member, address, ordinal };
      }
      const row = await outcomes.readCurrent(address);
      if (row && row.lifecycle !== 'skipped'
        && (row.attempt > 0 || !isWorkflowBlockUnstarted(row) || readPinnedWorkflowStepRevision(row) !== undefined)) {
        return { block: member, address, ordinal };
      }
    }
  };
  if (!omitted && (excludedTest ?? isWorkflowTestExcluded(block.id, scope, context))) {
    if (isWorkflowBlockUnstarted(current)) await skipWorkflowBlock(block, scope, context, parentKey, slot(index), 'not_selected');
    return;
  }
  if (context.inCancelCleanup && current && isWorkflowCancellationBoundary(persistedFailure(current, context.automationCause))) {
    assertWorkflowAbortSignal(context);
    return;
  }
  if (!omitted && !isSelectedTest && order !== 'reopened' && isWorkflowBlockUnstarted(current)) {
    const runWhen = block.runWhen ?? 'success';
    // Sequence advancement already proves success/skipped for an ordinary
    // successor: the catch below propagates failure unless the next block is
    // failure-only or always. Only a failure condition needs predecessor content;
    // reopening it for default/always would defeat the persisted frontier.
    if (runWhen === 'failure') {
      const predecessor = await readNeighbor(index, -1);
      const previous = predecessor && await (context.seed?.results ?? context.deps.store).readCurrent(predecessor.address);
      if (previous?.lifecycle !== 'failed') {
        await skipWorkflowBlock(block, scope, context, parentKey, slot(index), 'run_when_false');
        return;
      }
    }
  }
  let nextBlock = omitted ? undefined : (await readNeighbor(index, 1))?.block;
  const isPurposeCleanup = context.definition.purpose !== undefined && block.runWhen === 'always';
  try {
    if (!omitted && (!reused || restoresOutcome)) {
      await executeBlock(block, scope, frame, context, parentKey, slot(index), nextBlock?.runWhen === 'always', supplementalInputValues, markOmitted);
    }
  } catch (error) {
    nextBlock = (await readNeighbor(index, 1))?.block;
    if (error instanceof WorkflowLeafFailure && error.code === 'project_command_step_failed' && !reused && !context.signal?.aborted
      && block.kind === 'action' && block.actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1
      && declaresWorkflowReadingReportV1(block) && nextBlock?.kind === 'action' && nextBlock.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID
      && isWorkflowSeriesCondition(nextBlock.onlyWhen) && usesAddressedMetricReading(nextBlock.onlyWhen)
      && sameStrictJsonValue(nextBlock.onlyWhen.series.producer, { blockId: block.id, scope: { kind: 'current' } })) {
      const readingRoot = await readWorkflowCheckRoot(context);
      if (readingRoot && readingRoot.root.checkReading === undefined) {
        const failed = await context.deps.store.readCurrent({ ...coordinate, blockId: block.id, memberOrdinal: slot(index) });
        const report = failed?.reading?.reading;
        if (report?.kind === 'unavailable' && report.reason === 'command_failed') {
          const { root, at } = readingRoot;
          if (!root.checkReading) await context.deps.store.commitFact({ key: root.key, lifecycle: root.lifecycle,
            checkReading: { at, outcome: 'failed', reason: report.reason, told: false } });
          throw new WorkflowLeafFailure('failed', error.code, error.collectable, error.resultFailureReason,
            error.reasonMessage, error.failureCause);
        }
      }
    }
    if (!(error instanceof WorkflowLeafFailure && error.collectable) || context.signal?.aborted) throw error;
    const changed = hasNewOrder?.();
    if (!changed && !isPurposeCleanup && !runsAfterWorkflowFailure(nextBlock)) throw error;
    const failed = await context.deps.store.readCurrent({ ...coordinate, blockId: block.id, memberOrdinal: slot(index) });
    if (failed?.lifecycle !== 'failed') throw error;
    if (changed) throw new WorkflowStepRevisionChanged();
    // A failure handler can recover; an always block only runs cleanup.
    frame.collectedFailures = true;
    if (!isPurposeCleanup) return;
  }

  if (omitted) {
    if (!runsAfterWorkflowFailure(block)) return;
    if (hasNewOrder?.()) throw new WorkflowStepRevisionChanged();
    if (runsAfterWorkflowFailure((await readNeighbor(index, 1))?.block)) return;
  } else if (block.runWhen !== 'always' || (await readNeighbor(index, 1))?.block.runWhen === 'always') return;
  // Inspect the current facts for this cleanup sequence, including when reclaim
  // starts at its last block. Earlier failure handlers have their own sequence.
  const relevant: NonNullable<Awaited<ReturnType<typeof readNeighbor>>>[] = [];
  for (let prior = await readNeighbor(index, -1); prior; prior = await readNeighbor(prior.ordinal, -1)) {
    relevant.push(prior);
    if (prior.block.runWhen !== 'always') break;
  }
  for (const prior of relevant.reverse()) {
    if (isPurposeCleanup && prior.block.runWhen === 'always') break;
    const failed = await outcomes.readCurrent(prior.address);
    if (failed?.lifecycle === 'failed') {
      throw new WorkflowLeafFailure('failed', failed.reason ?? 'failed', true);
    }
  }
}

async function executeBlock(
  block: WorkflowBlock,
  scope: WorkflowInvocationPath['scope'],
  frame: Frame,
  context: ExecutionContext,
  parentKey: string | undefined,
  memberOrdinal: string,
  alwaysCleanupFollows: boolean,
  supplementalInputValues?: readonly WorkflowJsonValue[],
  markOmitted?: () => void,
): Promise<void> {
  const current = await context.deps.store.readCurrent({ runId: context.runId, blockId: block.id, scope, memberOrdinal,
    ...(parentKey ? { parentKey } : {}) });
  if (current?.lifecycle === 'skipped') {
    if (context.definition.purpose && block.kind === 'workflow') return;
    const skippedReason = WorkflowSkippedReasonV1Schema.safeParse(
      current.reason === EMPTY_REVIEW_REASON ? 'no_work' : current.reason,
    );
    if (skippedReason.success) {
      const persistedSummary = typeof current.reasonMessage === 'string' && current.reasonMessage.length > 0
        ? current.reasonMessage
        : undefined;
      throw new WorkflowFinishNoWorkTermination(skippedReason.data, persistedSummary);
    }
    requireSkipReason(current);
    return;
  }
  if (current?.lifecycle === 'completed' && current.containerResult) return;
  const execute = async (bodyContext: ExecutionContext) => {
    if (current?.lifecycle === 'failed' && (isPreparedBrowserFailure(current.reason) || context.seed?.isSeeded(current.recordId))) {
      if (!current.reason) throw new WorkflowExecutionSeedError('workflow_seed_cut_invalid');
      throw new WorkflowLeafFailure('failed', current.reason, true, undefined,
        isPreparedBrowserFailure(current.reason) ? current.reasonMessage : undefined);
    }
    if (isWorkflowBlockUnstarted(current) && !runsAfterWorkflowFailure(block)
      && !(block.kind === 'workflow'
        && workflowCallOwnsBrowser(bodyContext.definition.purpose, bodyContext.frozenChildren[block.workflowRef]?.purpose))) {
      const miss = await readUnrecordedBrowserFailure(bodyContext, frame);
      if (miss) {
        assertWorkflowAbortSignal(bodyContext);
        throw await recordFailedLeaf(block, scope, bodyContext, parentKey, memberOrdinal, miss, undefined, frame);
      }
    }
    try {
      await executeBlockBody(block, scope, frame, bodyContext, parentKey, memberOrdinal, alwaysCleanupFollows, current, supplementalInputValues, markOmitted);
    } catch (error) {
      if (!bodyContext.signal?.aborted && workflowHandlerFailure(error)) bodyContext.browserRun.film.failedAtMs ??= Date.now();
      throw error;
    }
  };
  const cleanupStop = context.inAlwaysHandler || context.inCancelCleanup ? context.deps.cleanupStop : undefined;
  const isCleanupLeaf = block.kind === 'step' || block.kind === 'action' || block.kind === 'code' || block.kind === 'wait';
  if (!cleanupStop || !isCleanupLeaf || (current && isTerminalWorkflowInvocationLifecycleV1(current.lifecycle))) {
    await executeBlockWithFailureHandler(block, scope, frame, context, parentKey, memberOrdinal, execute);
    return;
  }
  const step = new AbortController();
  const unregister = cleanupStop.registerStep(step);
  const signal = context.signal ? AbortSignal.any([context.signal, step.signal]) : step.signal;
  try {
    await executeBlockWithFailureHandler(block, scope, frame, {
      ...context, signal, cleanupStep: { signal: step.signal, parentSignal: context.signal },
    }, parentKey, memberOrdinal, execute);
  } catch (error) {
    if (!step.signal.aborted || !isWorkflowCancellationBoundary(error)) throw error;
    // The leaf has handled its Stop. Keep any claim-wide abort and let the next
    // block use its own signal and the existing always admission boundary.
    assertWorkflowAbortSignal(context);
  } finally {
    unregister();
  }
}

function workflowMetricReadingReference(condition: WorkflowSeriesCondition): WorkflowMetricReadingReference {
  return {
    producer: condition.series.producer,
    path: usesAddressedMetricReading(condition) ? [WORKFLOW_READING_RESULT_FIELD_V1, 'value']
      : [...condition.series.path, 'periods', 'last', 'value'],
  };
}

type WorkflowAlertNotice = Readonly<{
  copy?: WorkflowMetricPendingNotice['copy'];
  comparison?: Readonly<WorkflowMetricReadingReference & { value: number }>;
  notice?: WorkflowPrivateNotice;
  missingUpdates?: true;
  pendingMessage?: string;
  retainRequest?: (request: NonNullable<WorkflowMetricPendingNotice['request']>) => Promise<void>;
}>;

type WorkflowAlertRecovery = Readonly<{
  observationKey: string;
  state: WorkflowRunAlertConditionStateV1;
  destinations?: readonly HealthCheckAlertChannelV1[];
  partial: boolean;
}>;

function readWorkflowAlertDelivery(result: unknown, execution: WorkflowCoordinatorInvocation['execution']) {
  const receipt = NotificationsNotifyMeResultV1Schema.safeParse(result);
  if (!receipt.success) return undefined;
  const dispatched = execution?.kind === 'action'
    ? NotificationsNotifyMeInputV1Schema.safeParse(execution.input).data : undefined;
  return { receipt: receipt.data, dispatched };
}

/** A channel without destinations of its own names none. */
function gotWorkflowAlert(reached: readonly HealthCheckAlertChannelV1[], { channelId, destination }: HealthCheckAlertChannelV1): boolean {
  return reached.some(entry => entry.channelId === channelId
    && (entry.destination === undefined || isDeepStrictEqual(entry.destination, destination)));
}

async function readWorkflowCheckRoot(context: ExecutionContext) {
  const cause = context.automationCause;
  if (cause?.kind !== 'trigger') return undefined;
  const root = await context.deps.store.read(workflowInvocationKey({
    runId: context.runId, blockId: '$root', scope: [], attempt: 0,
  }));
  if (!root) throw new WorkflowInputResolutionError('invalid_condition');
  return { root, at: cause.triggerKind === 'schedule' ? cause.evidence.scheduledFor : cause.occurredAt };
}

type WorkflowMetricRunReaction = NonNullable<WorkflowRunAlertConditionStateV1['reaction']>;
type WorkflowMetricPendingNotice = NonNullable<WorkflowMetricRunReaction['untold']>;

function projectWorkflowCheckReading(
  at: number,
  evaluation: MetricAnomalyEvaluation | undefined,
  measured: Pick<CompleteMetricPeriod, 'period' | 'value'> | undefined,
  incompletePeriod?: CompleteMetricPeriod['period'],
  missedUpdate?: true,
): WorkflowCheckReadingV1 {
  if (missedUpdate) return { at, outcome: 'failed', reason: 'missing_updates', told: false };
  const selected = evaluation?.kind === 'incomplete' || !measured ? incompletePeriod : measured.period;
  const period = selected ? { period: selected } : {};
  if (evaluation?.kind !== 'normal' && evaluation?.kind !== 'anomaly') {
    return { at, ...period, outcome: 'failed', reason: evaluation?.kind ?? 'incomplete', told: false };
  }
  return { at, ...period, outcome: evaluation.kind === 'anomaly' ? 'crossed' : 'good', told: false,
    ...(measured && evaluation.comparedLimits !== undefined ? { value: measured.value, limits: evaluation.comparedLimits } : {}) };
}

export type WorkflowMetricCheckNowSelection = Readonly<{
  source: WorkflowActionLeafV1;
  condition: WorkflowSeriesCondition;
}>;

const workflowMetricSeriesActionId = formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1);

function isWorkflowMetricCheckNowSource(source: WorkflowActionLeafV1, condition: WorkflowSeriesCondition): boolean {
  const runsOnlySource = source.onlyWhen === undefined
    && source.runWhen === undefined
    && source.reviewVerification === undefined
    && source.onFailure === undefined
    && source.retry === undefined
    && source.pauseForReview === undefined
    && source.canvasDiscussionPublication === undefined;
  if (!runsOnlySource) return false;
  if (source.actionId === workflowMetricSeriesActionId) {
    return condition.series.path.length === 0 && source.report === undefined
      && Object.values(source.input).every(binding => listWorkflowActionFieldReferencesV1(binding)
        .every(reference => reference.kind === 'literal' || reference.kind === 'metric_series_range'));
  }
  if (!declaresWorkflowReadingReportV1(source) || !usesAddressedMetricReading(condition)) return false;
  if (source.actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1) {
    const bindings = Object.entries(source.input);
    if (!bindings.every(([, binding]) => binding.kind === 'literal')) return false;
    const input = ProjectScriptRunInputV1Schema.safeParse(Object.fromEntries(
      bindings.flatMap(([field, binding]) => binding.kind === 'literal' ? [[field, binding.value]] : []),
    ));
    return input.success && input.data.expectedReading !== undefined;
  }
  if (source.actionId !== ACTION_INVOKE_ACTION_ID_V1) return false;

  // Check now can run one read that takes a selected range without a previous Run or any other step.
  const { action, requiredReadOnly, input, ...other } = source.input;
  if (Object.keys(other).length !== 0 || action?.kind !== 'literal'
    || !PluginContributionIdentityV1Schema.safeParse(action.value).success
    || requiredReadOnly?.kind !== 'literal' || requiredReadOnly.value !== true || input?.kind !== 'object') return false;
  const fields = Object.values(input.fields);
  return fields.filter(field => field.kind === 'metric_series_range').length === 1
    && fields.every(field => field.kind === 'literal' || field.kind === 'metric_series_range');
}

/** Selects the one source a metric Check now may execute before the accepted definition is narrowed to it. */
export function selectWorkflowMetricCheckNow(
  definition: WorkflowDefinitionV1,
): WorkflowMetricCheckNowSelection | undefined {
  let selected: WorkflowMetricCheckNowSelection | undefined;
  for (const block of definition.blocks) {
    if (block.kind !== 'action' || block.actionId !== NOTIFICATION_NOTIFY_ME_ACTION_ID
      || !isWorkflowSeriesCondition(block.onlyWhen)) continue;
    const condition = block.onlyWhen;
    const producer = condition.series.producer;
    const source = definition.blocks.find((candidate): candidate is WorkflowActionLeafV1 => candidate.kind === 'action'
      && candidate.id === producer.blockId);
    if (producer.scope.kind !== 'current' || !source
      || !isWorkflowMetricCheckNowSource(source, condition) || selected !== undefined) return undefined;
    selected = { source, condition };
  }
  return selected;
}

function selectWorkflowMetricCheckNowSource(
  definition: WorkflowDefinitionV1,
  condition: WorkflowSeriesCondition,
): WorkflowActionLeafV1 | undefined {
  const [source] = definition.blocks;
  if (definition.blocks.length !== 1 || source?.kind !== 'action'
    || condition.series.producer.scope.kind !== 'current'
    || condition.series.producer.blockId !== source.id
    || !isWorkflowMetricCheckNowSource(source, condition)) return undefined;
  return source;
}

async function persistWorkflowMetricCheckNowReading(
  condition: WorkflowSeriesCondition,
  frame: Frame,
  context: ExecutionContext,
): Promise<void> {
  const root = await context.deps.store.readByLogicalInvocation(context.rootOwnerKey);
  if (!root || root.checkReading !== undefined) return;
  const at = root.acceptedAtMs;
  try {
    const series = await readWorkflowAnomalySeries(condition,
      captureWorkflowConditionRuntime(createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext)));
    const evaluation = evaluateWorkflowMetricSeries(series, condition, true).evaluation;
    await context.deps.store.commitFact({ key: root.key, lifecycle: root.lifecycle,
      checkReading: projectWorkflowCheckReading(at, evaluation, series.periods.at(-1)) });
  } catch (error) {
    if (!(error instanceof WorkflowInputResolutionError)) throw error;
    await context.deps.store.commitFact({ key: root.key, lifecycle: root.lifecycle,
      checkReading: { at, outcome: 'failed', reason: error.code, told: false } });
  }
}

async function persistWorkflowMetricCheckNowFailure(
  store: WorkflowCoordinatorStore,
  rootOwnerKey: string,
  runId: string,
  sourceBlockId: string,
  reason: string,
): Promise<boolean> {
  const source = await store.read(workflowInvocationKey({ runId, blockId: sourceBlockId, scope: [], attempt: 0 }));
  if (source?.lifecycle !== 'failed') return false;
  const root = await store.readByLogicalInvocation(rootOwnerKey);
  if (root && root.checkReading === undefined) {
    await store.commitFact({ key: root.key, lifecycle: root.lifecycle,
      checkReading: { at: root.acceptedAtMs, outcome: 'failed', reason, told: false } });
  }
  return true;
}

async function executeBlockBody(
  block: WorkflowBlock,
  scope: WorkflowInvocationPath['scope'],
  frame: Frame,
  context: ExecutionContext,
  parentKey: string | undefined,
  memberOrdinal: string,
  alwaysCleanupFollows: boolean,
  current: WorkflowCoordinatorInvocation | undefined,
  supplementalInputValues: readonly WorkflowJsonValue[] = [],
  markOmitted?: () => void,
): Promise<void> {
  if (current?.lifecycle === 'failed' && !current.container
    && (block.kind === 'if' || block.kind === 'loop' || block.kind === 'workflow' || block.kind === 'finish')) {
    // These blocks resolve inputs before opening their container or settling their outcome.
    // Reclaim must carry the saved failure past that input boundary.
    const failure = persistedFailure(current, context.automationCause);
    if (failure) throw failure;
  }
  const runtime = createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext,
    undefined, undefined, context.automationCause);
  let deliveredAlert: { observationKey: string; state: WorkflowRunAlertConditionStateV1 } | undefined;
  let recovery: WorkflowAlertRecovery | undefined;
  let alertNotice: WorkflowAlertNotice | undefined;
  const isSelectedTest = context.seed?.kind === 'test_step' && context.seed.classify({ blockId: block.id, scope }) === 'selected';
  const notifies = block.kind === 'action' && block.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID;
  const next = notifies ? readWorkflowSequenceMemberV1(frame.blocks, memberOrdinal, 1) : undefined;
  const investigation = (next?.kind === 'step' || next?.kind === 'workflow' || next?.kind === 'action')
    && next.metricReaction && 'notifyBlockId' in next.metricReaction && next.metricReaction.notifyBlockId === block.id
    ? next.metricReaction : undefined;
  if (!isSelectedTest && (isWorkflowBlockUnstarted(current) || (investigation && current?.lifecycle !== 'completed'))
    && 'onlyWhen' in block && block.onlyWhen) {
    let matched: boolean;
    let deliversMissingUpdates = false;
    const condition = block.onlyWhen;
    const cause = context.automationCause;
    if (condition.kind === 'list_changed') {
      if (!notifies) throw new WorkflowInputResolutionError('invalid_condition');
      const items = cause?.kind === 'trigger'
        ? await readWorkflowListChangeItems(condition, runtime.producerBinding, context)
        : [];
      matched = items.length > 0;
      if (matched) alertNotice = { notice: { kind: 'list', items } };
    } else if (isWorkflowSeriesCondition(condition) && (notifies || cause?.kind === 'trigger')) {
      const { root, at } = await readWorkflowCheckRoot(context) ?? {};
      const recordingRoot = at !== undefined && root?.checkReading === undefined ? root : undefined;
      const series = await readWorkflowAnomalySeries(condition, notifies ? runtime : captureWorkflowConditionRuntime(runtime))
        .catch(async (error: unknown) => {
          if (recordingRoot && at !== undefined && error instanceof WorkflowInputResolutionError) {
            await context.deps.store.commitFact({ key: recordingRoot.key, lifecycle: recordingRoot.lifecycle,
              checkReading: { at, outcome: 'failed', reason: error.code, told: false } });
          }
          throw error;
        });
      const latest = series.periods.at(-1);
      let noticeCopy: WorkflowAlertNotice['copy'];
      let noticeValue = latest?.value;
      let pointPeriodEnd = latest?.period.to;
      const incompletePeriod = usesAddressedMetricReading(condition) ? series.incompleteCurrentPeriod : undefined;
      let measured: Pick<CompleteMetricPeriod, 'period' | 'value'> | undefined = latest;
      let evaluation: MetricAnomalyEvaluation | undefined;
      let pending: WorkflowMetricPendingNotice | undefined;
      if (!notifies || cause?.kind !== 'trigger' || !root) {
        evaluation = evaluateWorkflowMetricSeries(series, condition, !!recordingRoot).evaluation;
        matched = evaluation.kind === 'anomaly';
      } else {
        // Child call sites share this Run's history. Loop members keep one observation per alert.
        const callPath = scope.flatMap(segment => segment.kind === 'workflow' ? [segment.blockId] : []);
        const observationKey = callPath.length === 0 ? block.id : JSON.stringify([...callPath, block.id]);
        const prior = root.alertConditionStates?.[observationKey] ?? null;
        const { viewId } = series.provenance;
        const view = typeof viewId === 'string' ? { viewId } : {};
        let decision: ReturnType<typeof decideWorkflowMetricAlertObservation>;
        let folded: ReturnType<typeof foldWorkflowMetricAlertObservations> | undefined;
        if (usesOrderedWorkflowMetricAlert(condition)) {
          const now = cause.triggerKind === 'schedule' ? cause.evidence.scheduledFor : root.acceptedAtMs;
          const observations = readWorkflowMetricAlertSeries({ series, condition, prior, now, ...view,
            requireCompleteLatest: usesAddressedMetricReading(condition), includeLimit: !!recordingRoot || investigation !== undefined });
          const lastObservation = observations.at(-1);
          measured = lastObservation;
          evaluation = lastObservation?.evaluation;
          folded = foldWorkflowMetricAlertObservations(observations, { series, condition, prior, now, ...view,
            scheduled: cause.triggerKind === 'schedule',
            priorComparable: prior?.reaction?.comparable ?? (prior === null && root.alertHistoryUnknown ? false : undefined) });
          decision = folded;
          const reading = folded.noticeReading;
          if ((folded.kind === 'deliver' || folded.kind === 'deliverRecovery') && reading) {
            noticeValue = reading.value;
            pointPeriodEnd = folded.noticeCurvePeriodTo ?? pointPeriodEnd;
            const toNoticeReading = ({ periodFrom, periodTo, value }: typeof reading) => ({
              value: String(value), periodStart: periodFrom, periodEnd: periodTo,
            });
            const threshold = condition.kind === 'threshold'
              ? { side: condition.direction, limit: String(condition.threshold) } : undefined;
            const secondThreshold = condition.kind === 'threshold' && reading.kind === 'severe' && condition.severeThreshold !== undefined
              ? { side: condition.direction, limit: String(condition.severeThreshold) } : undefined;
            noticeCopy = {
              kind: reading.kind === 'recovery' ? 'recovery' : threshold ? 'threshold' : 'alert',
              latest: toNoticeReading(reading),
              // A severe reading after the crossing is told in the person's own text, like the crossing itself.
              earlier: folded.earlierReadings.filter(earlier =>
                earlier.periodTo < Math.min(reading.periodTo, folded!.noticeCurvePeriodTo ?? reading.periodTo)).map(toNoticeReading),
              ...(threshold ? { threshold } : {}),
              ...(secondThreshold ? { secondThreshold } : {}),
              clock: 'local',
            };
          }
        } else {
          const observation = evaluateWorkflowMetricSeries(series, condition, !!recordingRoot);
          evaluation = observation.evaluation;
          decision = decideWorkflowMetricAlertObservation({ ...observation, condition, prior, now: Date.now(), ...view });
          if (decision.kind === 'deliverRecovery' && latest) {
            noticeCopy = {
              kind: 'recovery',
              latest: { value: String(latest.value), periodStart: latest.period.from, periodEnd: latest.period.to },
              clock: 'local',
            };
          }
        }
        // A fresh breach can notify before there is enough comparable history to investigate.
        const deliversCrossing = decision.kind === 'deliver';
        matched = deliversCrossing || decision.kind === 'deliverRecovery';
        const availability = folded ? folded.availability : cause.triggerKind === 'schedule' ? observeWorkflowMetricAvailability({
          series, condition, prior, measured: decision.kind === 'skip' ? undefined : decision.state,
          now: cause.evidence.scheduledFor, ...view,
        }) : undefined;
        deliversMissingUpdates = availability?.notice !== undefined;
        let retained: WorkflowRunAlertConditionStateV1 | undefined = availability?.stateBeforeDelivery;
        if (investigation) {
          const numeric = availability?.state ?? (decision.kind === 'skip' ? prior : decision.state);
          if (numeric) {
            // The producer and adjacent Notify literal were checked at ordinary Workflow admission.
            const binding = block.kind === 'action' ? block.input.open : undefined;
            const link = binding === undefined && usesAddressedMetricReading(condition) ? undefined
              : NotificationsDataViewOpenV1Schema.parse(binding?.kind === 'literal' ? binding.value : undefined);
            const saved = prior?.reaction?.runId === context.runId ? prior.reaction : undefined;
            // Settling a notice across a gap does not establish a comparable crossing.
            const investigationComparison = prior?.reaction?.comparable === false && prior.reaction.untold
              ? undefined : folded?.investigation;
            const limit = condition.kind === 'threshold' ? { value: condition.threshold, side: condition.direction } as const : undefined;
            const measured = investigationComparison?.crossing;
            const crossing = measured && retainWorkflowMetricCrossingV1(measured, series.periods, limit);
            const comparison = saved ?? {
              comparable: investigationComparison?.comparable ?? false,
              ...(crossing && measured ? { evidence: {
                ...crossing, name: investigation.name, ...(link ? { link } : {}),
                readings: series.periods.filter(point => point.period.to >= measured.from && point.period.to <= crossing.period.to)
                  .map(({ period, value }) => ({ period, value })),
              } satisfies WorkflowMetricInvestigationEvidenceV1 } : {}),
            };
            const curve = deliversCrossing && pointPeriodEnd !== undefined
              ? buildWorkflowMetricNoticeCurveV1(series.periods, pointPeriodEnd, limit)
              : undefined;
            const inherited = prior?.conditionFingerprint === numeric.conditionFingerprint ? prior?.reaction?.untold : undefined;
            const untold = saved?.untold ?? inherited ?? (curve ? { curve, ...(noticeCopy ? { copy: noticeCopy } : {}) } : undefined);
            // Persist the observation before either effect. A notice receipt clears only the amount owed to Notify.
            retained = { ...numeric, reaction: { ...comparison, runId: context.runId,
              ...(untold ? { untold } : {}), ...((saved?.notifyMissingUpdates || deliversMissingUpdates) ? { notifyMissingUpdates: true } : {}),
            } };
            deliversMissingUpdates = retained.reaction?.notifyMissingUpdates === true;
            if (untold && (saved || (!availability?.missedUpdate && series.provenance.completeness.complete && !series.truncatedTail))) {
              pending = untold;
              noticeCopy = untold.copy;
              matched = true;
              deliveredAlert = { observationKey, state: retained };
            }
          }
        }
        if (!deliveredAlert) {
          if (decision.kind === 'deliver') {
            deliveredAlert = { observationKey, state: availability?.state ?? decision.state };
          } else if (decision.kind === 'deliverRecovery') {
            if (!noticeCopy) throw new WorkflowInputResolutionError('invalid_condition');
            recovery = { observationKey, state: (investigation ? retained : undefined) ?? availability?.state ?? decision.state,
              destinations: prior?.reachedDestinations, partial: prior?.signal === 'recovered' };
          } else {
            retained ??= availability?.state ?? (decision.kind === 'skip' ? undefined : decision.state);
          }
        }
        if (retained || recordingRoot) {
          await context.deps.store.commitFact({ key: root.key, lifecycle: root.lifecycle,
            ...(retained ? { alertConditionStates: { [observationKey]: retained } } : {}),
            ...(recordingRoot && at !== undefined ? { checkReading: projectWorkflowCheckReading(at, evaluation, measured, incompletePeriod,
              matched ? undefined : availability?.missedUpdate) } : {}) });
        }
      }
      if (!notifies && recordingRoot && at !== undefined) {
        await context.deps.store.commitFact({ key: recordingRoot.key, lifecycle: recordingRoot.lifecycle,
          checkReading: projectWorkflowCheckReading(at, evaluation, measured, incompletePeriod) });
      }
      if (notifies && matched) {
        const limit = condition.kind === 'threshold' ? { value: condition.threshold, side: condition.direction } : undefined;
        const curve = pointPeriodEnd === undefined ? undefined : buildWorkflowMetricNoticeCurveV1(series.periods, pointPeriodEnd, limit);
        alertNotice = { copy: noticeCopy, notice: { kind: recovery ? 'recovery' : 'crossing', curve: pending?.curve ?? curve },
          ...(noticeValue !== undefined
            ? { comparison: { ...workflowMetricReadingReference(condition), value: noticeValue } } : {}) };
        if (pending && deliveredAlert?.state.reaction) {
          const { observationKey, state } = deliveredAlert;
          const reaction = deliveredAlert.state.reaction;
          const pendingCurve = pending.curve;
          const pendingRequest = pending.request;
          alertNotice = {
            ...alertNotice,
            notice: { kind: 'crossing', curve: pendingCurve, occurrenceRequestId: pendingRequest?.id },
            ...(pendingRequest ? { pendingMessage: pendingRequest.message } : { retainRequest: request =>
              commitWorkflowAlertRecovery(observationKey, { ...state, reaction: { ...reaction, untold: { curve: pendingCurve, request } } }, context),
            }),
          };
        }
      }
      if (deliversMissingUpdates) alertNotice = { ...alertNotice, missingUpdates: true };
    } else matched = await evaluateWorkflowCondition(block.onlyWhen, runtime);
    if (block.kind === 'action' && block.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID) {
      const message = block.input.message;
      if (message?.kind === 'result' && message.path.length === 0) {
        const source = await runtime.producerBinding.resolve(message.producer);
        // Bind the actual evaluated condition to its whole text result, not a sentinel,
        // logical step name, or the last leaf. Completed result rows stay immutable.
        if (source?.blockKind === 'step' && typeof source.result === 'string') {
          // readCurrent selects children under a parent; the accepted root is already
          // loaded under its canonical key, not a child of itself.
          const root = await context.deps.store.read(workflowInvocationKey({ runId: context.runId, blockId: '$root', scope: [], attempt: 0 }));
          if (root) await context.deps.store.commitFact({ key: root.key, lifecycle: root.lifecycle,
            resultProvenance: { [source.recordId]: { notificationCondition: matched && !recovery ? 'matched' : 'suppressed' } } });
        }
      }
    }
    if (!matched && !deliversMissingUpdates) {
      await skipWorkflowBlock(block, scope, context, parentKey, memberOrdinal, 'condition_false');
      return;
    }
  }
  if (block.kind === 'finish') {
    if (current?.lifecycle === 'completed') {
      const persistedSummary = typeof current.reasonMessage === 'string' && current.reasonMessage.length > 0
        ? current.reasonMessage
        : undefined;
      throw new WorkflowFinishNoWorkTermination(block.outcome, persistedSummary);
    }
    if (context.seed && !context.seed.shouldExecute({ blockId: block.id, scope })) return;
    assertWorkflowAbortSignal(context);
    let summaryText: string | undefined;
    if (block.summary !== undefined) {
      const resolvedSummary = await resolveWorkflowValueReference(block.summary, runtime);
      if (typeof resolvedSummary === 'string' && resolvedSummary.trim().length > 0) {
        summaryText = resolvedSummary.trim();
      }
    }
    const address = { runId: context.runId, blockId: block.id, scope, memberOrdinal, ...(parentKey ? { parentKey } : {}) };
    const key = workflowInvocationKey({ runId: context.runId, blockId: block.id, scope, attempt: 0 });
    const admitted = await context.deps.store.ensureIntent({
      key,
      recordId: context.deps.allocateInvocationRecordId(),
      acceptedAtMs: Date.now(),
      runId: context.runId,
      blockId: block.id,
      blockKind: 'finish',
      memberOrdinal,
      ...(parentKey ? { parentKey } : {}),
      path: { blockId: block.id, scope },
      attempt: 0,
      lifecycle: 'pending',
    });
    if (admitted.lifecycle !== 'completed') {
      await context.deps.store.commitFact({
        key: admitted.key,
        lifecycle: 'completed',
        reason: block.outcome,
        ...(summaryText !== undefined ? { reasonMessage: summaryText } : {}),
      });
      if (context.deps.onInvocationSettled) {
        const settled = await context.deps.store.readCurrent(address);
        if (settled && settled.lifecycle === 'completed') {
          await context.deps.onInvocationSettled({
            runId: context.runId,
            invocation: settled,
            ...(context.signal ? { signal: context.signal } : {}),
          });
        }
      }
    }
    const persistedSummary = admitted.lifecycle === 'completed'
      && typeof admitted.reasonMessage === 'string' && admitted.reasonMessage.length > 0
      ? admitted.reasonMessage
      : summaryText;
    throw new WorkflowFinishNoWorkTermination(block.outcome, persistedSummary);
  }
  if (block.kind === 'step' || block.kind === 'action' || block.kind === 'code' || block.kind === 'wait' || block.kind === 'workflow') {
    let crossing: WorkflowMetricInvestigationEvidenceV1 | undefined;
    const unfinishedWorkflowInputs = block.kind === 'workflow' && current?.lifecycle === 'running'
      && current.container?.kind === 'body' && current.container.frameInputs === undefined;
    const replayMappedRunNow = block.kind === 'action' && block.metricReaction?.crossingInputs !== undefined
      && readReplayedCheckRunNow(block, current) !== undefined;
    if ((block.kind === 'step' || block.kind === 'workflow' || block.kind === 'action') && block.metricReaction && !isSelectedTest
      && (isWorkflowBlockUnstarted(current) || unfinishedWorkflowInputs || replayMappedRunNow)) {
      const metricReaction = block.metricReaction;
      if ('homeThreshold' in metricReaction) {
        const admitted = context.sourceKey === '$root' ? context.deps.homeViewCheck : undefined;
        const viewRef = context.authoredDefinition.homeViewCheck?.viewRef;
        if (admitted && viewRef) {
          const { originalView, ...observation } = admitted;
          crossing = { ...observation, name: metricReaction.name,
            readings: admitted.chart.points.map(({ periodStart, periodEnd, value }) => ({
              period: { from: periodStart, to: periodEnd }, value,
            })),
            link: { kind: 'data_view', artifactId: originalView?.viewId ?? viewRef.artifactId,
              revision: originalView?.viewRevision ?? viewRef.revision.bodyVersion } };
        }
      } else {
        const root = context.automationCause?.kind === 'trigger' && await context.deps.store.read(workflowInvocationKey({
          runId: context.runId, blockId: '$root', scope: [], attempt: 0,
        }));
        const reaction = root ? root.alertConditionStates?.[metricReaction.notifyBlockId]?.reaction : undefined;
        if (reaction?.runId === context.runId) crossing = reaction.evidence;
      }
      if (!crossing && !replayMappedRunNow) {
        await skipWorkflowBlock(block, scope, context, parentKey, memberOrdinal, 'condition_false');
        return;
      }
      if (crossing && block.kind === 'step' && metricReaction.crossingInputs) {
        supplementalInputValues = [...supplementalInputValues, bindCheckCrossing(crossing, metricReaction.crossingInputs)];
      }
    }
    let queued = current;
    const execute = async () => {
      if (await skipOmittedWorkflowMember(block, scope, context, parentKey, memberOrdinal, queued)) {
        markOmitted?.();
        return;
      }
      if (block.kind === 'wait') return await executeWaitBlock(block, scope, frame, context, parentKey, memberOrdinal);
      if (block.kind === 'workflow') return await executeWorkflowBlock(block, scope, frame, context, parentKey, memberOrdinal, crossing);
      await executePublishedLeaf(block, scope, frame, context, parentKey, memberOrdinal, supplementalInputValues, recovery, alertNotice, crossing, markOmitted);
    };
    if ('oneAtATime' in block && block.oneAtATime && context.oneAtATime
      && !(current && isTerminalWorkflowInvocationLifecycleV1(current.lifecycle))
      && (!context.seed || context.seed.shouldExecute({ blockId: block.id, scope }))) {
      const key = current?.key ?? workflowInvocationKey({ runId: context.runId, blockId: block.id, scope, attempt: 0 });
      try {
        await context.oneAtATime.run(execute, {
          key, ...(context.signal ? { signal: context.signal } : {}), assertOpen: () => assertWorkflowAbortSignal(context),
          onWaiting: async () => {
            if (current) return;
            try {
              queued = await context.deps.store.ensureIntent({ key, runId: context.runId, blockId: block.id,
                blockKind: block.kind, path: { blockId: block.id, scope }, ...(parentKey ? { parentKey } : {}), memberOrdinal,
                recordId: context.deps.allocateInvocationRecordId(), acceptedAtMs: Date.now(),
                attempt: 0, lifecycle: 'waiting_for_capacity' });
            } catch (error) {
              await reconcileAdmissionRefusal(context);
              throw error;
            }
          },
        });
      } catch (error) {
        const abort = classifyWorkflowAbort(context.signal);
        if (abort === 'fail_stop' || abort === 'cancelled') {
          try {
            const queued = await context.deps.store.read(key);
            if (queued?.lifecycle === 'waiting_for_capacity') {
              await context.deps.store.commitFact({ key, lifecycle: 'cancelled',
                reason: abort === 'fail_stop' ? failStopCausalReason(context.signal) : WORKFLOW_CANCEL_REQUESTED_ABORT_REASON });
            }
          } catch {
            logger.warn('[workflows] Could not close a step waiting for capacity.', { runId: context.runId, blockId: block.id });
          }
        }
        throw error;
      }
    } else {
      await execute();
    }
    if (block.kind === 'action' && deliveredAlert && current?.lifecycle !== 'completed') {
      const completed = await context.deps.store.readCurrent({ runId: context.runId, blockId: block.id, scope, memberOrdinal,
        ...(parentKey ? { parentKey } : {}) });
      const delivery = completed?.lifecycle === 'completed'
        ? readWorkflowAlertDelivery(completed.result, completed.execution) : undefined;
      if (delivery) {
        const root = await context.deps.store.read(workflowInvocationKey({ runId: context.runId,
          blockId: '$root', scope: [], attempt: 0 }));
        if (!root) throw new WorkflowInputResolutionError('invalid_condition');
        const earlier = deliveredAlert.state.reachedDestinations ?? [];
        const reached = (delivery.receipt.reached ?? []).filter(destination => !gotWorkflowAlert(earlier, destination));
        const choseChannels = delivery.dispatched?.channels !== undefined || delivery.dispatched?.channelDestinations !== undefined;
        const { reaction, ...state } = deliveredAlert.state;
        const { untold: _untold, ...told } = reaction ?? {};
        await context.deps.store.commitFact({ key: root.key, lifecycle: root.lifecycle,
          alertConditionStates: { [deliveredAlert.observationKey]: { ...state,
            ...(reaction ? { reaction: { ...told, runId: reaction.runId, comparable: reaction.comparable } } : {}),
            lastDeliveredAt: Date.now(),
            ...(choseChannels && deliveredAlert.state.signal === 'active' ? { reachedDestinations: [...earlier, ...reached] } : {}) } } });
      }
    }
    return;
  }
  if (block.kind === 'group') {
    await ensureAndCommitContainer(block, scope, context, parentKey, memberOrdinal, async (key, recordId) => {
      const groupFrame: Frame = { ...childFrame(frame, Number(memberOrdinal)), structuralKey: key, scope, blocks: workflowGroupInvocationBlocksV1(block) };
      const wrapped = readWrappedWorkflowSuiteTestV1(block, context.definition.purpose);
      const excludedTest = wrapped && isWorkflowTestExcluded(wrapped.test.id, scope, context);
      if (wrapped && excludedTest) {
        await executeSequenceBlock(block.body, wrapped.index, scope, groupFrame, context, key, undefined, excludedTest);
        return;
      }
      const ownsBrowserPreparation = wrapped !== undefined && context.hasBrowserSet;
      let testFilm: TestFilmOccurrence | undefined;
      const wrappedTestFilm = wrapped && context.deps.publishTestFilm && context.deps.browserAccountId ? {
        parentKey: key,
        blockId: wrapped.test.id,
        retain: (occurrence: TestFilmOccurrence) => { testFilm = occurrence; },
      } : undefined;
      const groupContext: ExecutionContext = ownsBrowserPreparation || wrappedTestFilm ? {
        ...context,
        ...(ownsBrowserPreparation ? {
          browserRun: createWorkflowBrowserRun(recordId),
          browserPreparationScope: context.browserPreparations.enter(key, context.browserPreparationScope),
        } : {}),
        ...(wrappedTestFilm ? { wrappedTestFilm } : {}),
      } : context;
      const isSetup = groupContext.definition.purpose !== undefined && block.purpose === 'setup';
      let browserFailure: Awaited<ReturnType<typeof settlePreparedBrowsers>>;
      let hooksSettled = false;
      try {
        await executeWorkflowHandlers({ context: groupContext, body: async () => {
          let index = 0;
          try {
            for (; index < block.body.length; index++) {
              await executeSequenceBlock(block.body, index, scope, groupFrame, groupContext, key,
                undefined, index === wrapped?.index ? excludedTest : undefined);
            }
            if (isSetup && groupFrame.collectedFailures) {
              const failure = await readWorkflowPurposeFailure(groupContext, groupFrame, { ownerKey: key, setupGroup: true });
              if (failure) throw new WorkflowLeafFailure('failed', failure.reason, true);
            }
          } catch (error) {
            if (wrapped && index < wrapped.index && error instanceof WorkflowLeafFailure
              && error.state === 'failed' && (error.code === WORKFLOW_NOT_SET_UP || error.code === 'navigation_failed')) {
              // Reclaim sees the setup's terminal row and follows the same handoff.
              assertWorkflowAbortSignal(context);
              const ordinal = String(wrapped.index);
              await executeBlockWithFailureHandler(wrapped.test, scope, groupFrame, groupContext, key, ordinal, async (bodyContext) => {
                throw await recordFailedLeaf(wrapped.test, scope, bodyContext, key, ordinal, { reason: error.code });
              });
              return;
            }
            const setupFailure = isSetup && !context.signal?.aborted ? workflowHandlerFailure(error) : undefined;
            if (setupFailure && setupFailure.code !== 'navigation_failed') {
              throw new WorkflowLeafFailure('failed', WORKFLOW_NOT_SET_UP, true);
            }
            throw error;
          }
        }, ...(context.definition.purpose ? { onAlwaysFailure: () => { groupFrame.collectedFailures = true; } } : {}),
        ...(block.always?.length ? { always: (handlerContext) =>
          executeWorkflowHandlerBlocks(groupFrame.blocks, block.body.length, groupFrame.blocks.length, groupFrame, handlerContext, key) } : {}) });
        hooksSettled = true;
      } finally {
        if (ownsBrowserPreparation) browserFailure = await settlePreparedBrowsers(groupContext.browserRun);
        if (testFilm) {
          publishTestFilm(context.deps, { ...testFilm,
            fullyPassed: testFilm.fullyPassed && hooksSettled && !groupFrame.collectedFailures && !browserFailure });
        }
      }
      if (browserFailure) throw new WorkflowLeafFailure('failed', browserFailure.reason, true, undefined, browserFailure.reasonMessage);
      if (groupFrame.collectedFailures) frame.collectedFailures = true;
    });
    return;
  }
  if (block.kind === 'if') {
    const key = workflowInvocationKey({ runId: context.runId, blockId: block.id, scope, attempt: 0 });
    const existing = await context.deps.store.readCurrent({
      runId: context.runId, blockId: block.id, scope, memberOrdinal, ...(parentKey ? { parentKey } : {}),
    });
    const captured = existing?.container ?? context.seed?.readEnclosing({ blockId: block.id, scope });
    const selected = captured?.kind === 'if'
      ? captured.selected
      : await evaluateWorkflowCondition(block.when, runtime) ? 'then' : 'otherwise';
    if (selected === 'otherwise' && block.otherwise.length === 0) {
      await skipWorkflowBlock(block, scope, context, parentKey, memberOrdinal, 'condition_false');
      return;
    }
    await ensureAndCommitContainer(block, scope, context, parentKey, memberOrdinal, async (key) => {
      const selectedBlocks = selected === 'then' ? block.then : block.otherwise;
      const branchFrame = childFrame(frame, Number(memberOrdinal));
      branchFrame.structuralKey = key;
      branchFrame.blocks = selectedBlocks;
      const row = await context.deps.store.read(key);
      const branch = row?.container?.kind === 'if' ? row.container : undefined;
      const nextBlockOrdinal = branch && !branch.sequenceCursor ? Number(branch.nextBlockOrdinal) : 0;
      let finalContainer: WorkflowContainerProgressV1 | undefined;
      await executeOrderedWorkflowSequence({
        blocks: selectedBlocks, start: nextBlockOrdinal, scope, frame: branchFrame, context, parentKey: key,
        key: workflowSequenceKeyV1(block.id, selected),
        cursor: branch?.sequenceCursor,
        advance: async (next, last, _block, _ordered, sequenceCursor) => {
          const container: WorkflowContainerProgressV1 = { kind: 'if', selected, nextBlockOrdinal: String(next),
            ...(sequenceCursor && { sequenceCursor }) };
          if (last) finalContainer = container;
          else {
            await context.deps.store.commitFact({ key, lifecycle: 'running', container });
            finalContainer = undefined;
          }
        },
      });
      return finalContainer;
    }, existing?.container?.kind === 'if' ? existing.container : { kind: 'if', selected, nextBlockOrdinal: '0' });
    return;
  }
  if (block.kind === 'parallel') {
    await ensureAndCommitContainer(block, scope, context, parentKey, memberOrdinal, async (containerKey) => {
      const containerRecord = await context.deps.store.read(containerKey);
      if (!containerRecord) throw new WorkflowRuntimeInterruption();
      const failStopReason = `container_fail_stop:${containerRecord.recordId}`;
      const semaphore = new OptionalSemaphore(block.maxConcurrent);
      const failStop = new AbortController();
      const turn = await createParallelStepSemaphore(block, scope, context, current !== undefined);
      const scopedContext = { ...context, oneAtATime: turn.semaphore };
      const parallelContext = block.failurePolicy === 'fail_stop'
        ? withAbortSignal(scopedContext, failStop.signal)
        : { ...scopedContext, settlesCaughtFailures: true };
      // Work queued behind the limiter admits after an earlier branch has run.
      const concurrent = block.branches.length > 1 && (block.maxConcurrent === undefined || block.maxConcurrent >= block.branches.length);
      let reviewReads: ActionExecutorContext['reviewEngineAdmissionReads'];
      const readReviewEvidence = () => reviewReads ??= createReviewEngineAdmissionReadsV1(parallelContext.signal);
      const branches = block.branches.map((branch, index) => {
        return {
          branch,
          memberOrdinal: String(index),
          scope: [...scope, { kind: 'branch' as const, blockId: block.id, branchId: branch.id }],
        };
      });
      const advance = createMemberFrontier(containerRecord.container?.kind === 'parallel' ? Number(containerRecord.container.nextBranchOrdinal) : 0,
        async (next) => { await context.deps.store.commitFact({ key: containerKey, lifecycle: 'running',
          container: { kind: 'parallel', nextBranchOrdinal: String(next) } }); });
      const scheduledBranches = await orderPipelinesForRecovery(branches, context, containerKey, frame, block.failurePolicy === 'collect_outcomes', turn.reservation);
      const branchSettlements = await Promise.allSettled(scheduledBranches.map(({ branch, scope: branchScope }) => semaphore.run(async () => {
        if (failStop.signal.aborted) {
          await closeWaitingAfterFailStop({ owner: block, scope: branchScope, context,
            parentKey: containerKey, memberOrdinal: String(block.branches.indexOf(branch)), reason: failStopReason });
          throw failStop.signal.reason;
        }
        const branchFrame = childFrame(frame, Number(memberOrdinal));
        const [leaf] = branch.blocks;
        const branchContext = concurrent && branch.blocks.length === 1 && leaf?.kind === 'action'
          && leaf.actionId === REVIEW_START_ACTION_ID_V1 && !leaf.retry
          ? { ...parallelContext, reviewEngineAdmissionReads: readReviewEvidence }
          : parallelContext;
        try {
          await executeBodyFrame({
            owner: block,
            source: { kind: 'branch', branchId: branch.id },
            blocks: blocksOf(branch),
            scope: branchScope,
            frame: branchFrame,
            context: branchContext,
            parentKey: containerKey,
            memberOrdinal: String(block.branches.indexOf(branch)),
            ...(block.failurePolicy === 'fail_stop' ? { failStopReason } : {}),
            onFrameStarted: async () => await advance(block.branches.indexOf(branch) + 1),
          });
          if (branchFrame.collectedFailures) frame.collectedFailures = true;
        } catch (error) {
          if (isWorkflowPersonStopHold(error)) throw error;
          if (!(error instanceof WorkflowLeafFailure && error.collectable)) context.admissionGate.closeUnclaimedReservations(error);
          if (error instanceof WorkflowControlBoundary || error instanceof WorkflowRuntimeInterruption) throw error;
          if (block.failurePolicy === 'fail_stop' || !(error instanceof WorkflowLeafFailure && error.collectable)) {
            if (!failStop.signal.aborted) failStop.abort(new WorkflowFailStopClosure(failStopReason, error));
            throw error;
          }
          frame.collectedFailures = true;
        }
      }, {
        onWaiting: async () => {
          await persistWaitingForCapacity({ owner: block, source: { kind: 'branch', branchId: branch.id }, scope: branchScope, context,
            parentKey: containerKey, memberOrdinal: String(block.branches.indexOf(branch)) });
        },
        // A fail-stop is settled by the branch itself, which closes its waiting record.
        assertOpen: () => assertWorkflowAbortSignal(context),
      }).finally(() => turn.reservation?.release(branchScope))));
      const rejectedBranches = branchSettlements.filter(
        (settlement): settlement is PromiseRejectedResult => settlement.status === 'rejected',
      );
      const rejectedBranch = rejectedBranches.find(({ reason }) => !isWorkflowPersonStopHold(reason)) ?? rejectedBranches[0];
      if (rejectedBranch) {
        const failure: unknown = failStop.signal.reason instanceof WorkflowFailStopClosure
          ? failStop.signal.reason.original
          : failStop.signal.reason ?? rejectedBranch.reason;
        // A definitive branch failure can leave the enclosing sequence to run
        // cleanup. Commit the failed group before its frontier advances.
        if (alwaysCleanupFollows && block.failurePolicy === 'fail_stop'
          && failure instanceof WorkflowLeafFailure && failure.collectable) {
          throw new WorkflowLeafFailure('failed', failure.code, true);
        }
        throw failure;
      }
    }, { kind: 'parallel', nextBranchOrdinal: '0' });
    return;
  }
  await executeLoop(block, scope, frame, context, parentKey, memberOrdinal);
}

function blocksOf(branch: { blocks: readonly WorkflowBlock[] }): readonly WorkflowBlock[] {
  return branch.blocks;
}

async function reserveOwnedNativeInputs(context: ExecutionContext, run: Frame['resultContext']): Promise<void> {
  if (!context.materializedLeaves.some(leaf => leaf.kind === 'step' && (leaf.executionTarget.kind === 'detached_run'
    || leaf.engineBindings?.selections.some(choice => choice.executionTarget.kind === 'detached_run')))) return;
  const store = context.deps.store;
  const candidates = await store.listByLifecycle({ runId: context.runId,
    lifecycles: [...CAPACITY_OCCUPYING_LIFECYCLES, 'outcome_uncertain'] });
  for (const admitted of candidates) {
    if (admitted.lifecycle === 'waiting_for_review') continue;
    if (admitted.execution?.kind !== 'detached_run' && admitted.lifecycle !== 'admitting') continue;
    const readInvocation = store.readInvocationBindingRow;
    if (!readInvocation) throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
    const row = await readInvocation(admitted.recordId);
    if (!row) throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
    if (row.progress.blockKind !== 'step') continue;
    const current = await store.readCurrent({ runId: context.runId, blockId: admitted.blockId,
      scope: admitted.path.scope, memberOrdinal: row.index.memberOrdinal,
      ...(admitted.parentKey ? { parentKey: admitted.parentKey } : {}) });
    if (current?.recordId !== admitted.recordId) continue;
    const recorded = await resolveRecordedConversationBinding(row, context, run, admitted.execution);
    if (!recorded) continue;
    const key = await resolveConversationAdmissionKey({ ...recorded, admitted, context, run });
    if (key) await context.admissionGate.reserve(key, admitted.recordId);
  }
}

async function resolveRecordedConversationBinding(
  invocation: NonNullable<Awaited<ReturnType<WorkflowCoordinatorStore['readInvocationBindingRow']>>>,
  context: ExecutionContext,
  run: Frame['resultContext'],
  execution?: WorkflowCoordinatorInvocation['execution'],
) {
  const store = context.deps.store;
  const structure = await resolveWorkflowInvocationStructure({ definition: run.definition,
    inputs: run.runInputs, frozenChildren: run.frozenChildren, invocation,
    readInvocation: store.readInvocationBindingRow,
    keyOfInvocation: ({ index, progress }) => workflowInvocationKey({ runId: index.runId,
      blockId: progress.invocationPath.blockId, scope: progress.invocationPath.scope, attempt: Number(index.attempt) }),
  });
  if (!structure) throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
  const binding = createWorkflowProducerBinding({ runId: context.runId, store, frame: structure.frame, inputs: structure.inputs });
  const { leaf, producerBinding } = await resolveInvocationLeaf({
    ...context, definition: structure.definition, authoredDefinition: structure.definition,
    sourceKey: structure.sourceKey, itemValue: structure.frame.item?.value, inputs: structure.inputs,
  }, structure.step, structure.frame, binding, execution);
  if (leaf.executionTarget.kind !== 'detached_run') return undefined;
  return {
    conversationBinding: resolveWorkflowConversationBinding({
      execution: leaf.selection,
      authoredConversation: leaf.authoredStep.execution?.conversation,
      inheritedOwnerKey: structure.inheritedConversationOwnerRecordId,
      rootOwnerKey: structure.rootConversationOwnerRecordId, targetClass: 'detached_run', frame: structure.frame,
    }),
    producerBinding,
  };
}

async function resolveConversationAdmissionKey(params: Readonly<{
  conversationBinding: WorkflowConversationBinding;
  producerBinding: WorkflowProducerBinding;
  admitted: WorkflowCoordinatorInvocation;
  context: ExecutionContext;
  run: Frame['resultContext'];
}>): Promise<string | undefined> {
  const { conversationBinding, context, admitted, run } = params;
  if (conversationBinding.kind === 'shared') return workflowConversationAdmissionKey(conversationBinding);
  const store = context.deps.store;
  const producer = admitted.recovery?.conversation === 'same_conversation'
    ? await readRetainedConversationAttempt(admitted, store, { previousOnly: true })
    : admitted.recovery?.conversation !== 'fresh_agent' && conversationBinding.kind === 'from_step'
      ? await params.producerBinding.resolve(conversationBinding.producer) : undefined;
  const execution = admitted.execution ?? producer?.execution;
  if (execution?.kind !== 'detached_run') return undefined;
  // A producer keeps its recorded owner when a recovery moves the shared pointer.
  if (producer?.execution?.kind === 'detached_run' && producer.execution.runId === execution.runId) {
    const row = await store.readInvocationBindingRow(producer.recordId);
    const recorded = row && await resolveRecordedConversationBinding(row, context, run, producer.execution);
    if (recorded) return await resolveConversationAdmissionKey({ ...recorded, admitted: producer, context, run });
  }
  return `retained:${execution.runId}`;
}

async function readRetainedConversationAttempt(row: WorkflowCoordinatorInvocation, store: WorkflowCoordinatorStore, options?: { previousOnly: true }) {
  const invocation = await store.readInvocationBindingRow(row.recordId);
  if (!invocation) return undefined;
  const retained = await resolveWorkflowRetainedConversationAttemptV1({
    invocation: options?.previousOnly ? { ...invocation, progress: { ...invocation.progress, execution: undefined } } : invocation,
    readInvocation: store.readInvocationBindingRow,
  });
  return retained ? await store.readByLogicalInvocation(retained.index.id) : undefined;
}

async function awaitReviewedInvocation(row: WorkflowCoordinatorInvocation, context: ExecutionContext) {
  try { return await context.holds.wait(row, context.signal); }
  catch (error) {
    if (error instanceof WorkflowControlBoundary && error.state === 'cancelled') {
      await context.deps.store.commitFact({ key: row.key, lifecycle: 'cancelled',
        ...(classifyWorkflowAbort(context.signal) === 'fail_stop' ? { reason: failStopCausalReason(context.signal) } : {}) });
    }
    throw error;
  }
}

async function enterReview(
  fact: Parameters<WorkflowCoordinatorStore['commitFact']>[0],
  context: ExecutionContext,
  onCommitted?: () => void,
) {
  const row = await context.deps.store.commitFact({ ...fact, lifecycle: 'waiting_for_review' });
  onCommitted?.();
  if (row.lifecycle === 'waiting_for_review' && !row.wait?.dateOnly) {
    await context.deps.onReviewEntered?.({ runId: context.runId, invocation: row });
  }
  return row;
}

function createWorkflowActionStepReview({
  context, scope, actionRecordId, readParent, ensureParent,
}: Readonly<{
  context: ExecutionContext;
  scope: WorkflowInvocationPath['scope'];
  actionRecordId: string;
  readParent: () => WorkflowCoordinatorInvocation | undefined;
  ensureParent: () => Promise<WorkflowCoordinatorInvocation>;
}>): WorkflowActionStepReview {
  return {
    actionRecordId,
    trackPreparation: prepare => context.holds.track(prepare),
    read: async () => {
      const row = readParent();
      if (!row) return undefined;
      const id = workflowActionApprovalIdV1(row.recordId);
      const held = await context.deps.store.readCurrent({ runId: context.runId, blockId: id,
        scope, parentKey: row.key, memberOrdinal: '0' });
      if (held?.recordId !== id || held.lifecycle === 'pending') return undefined;
      return held.lifecycle === 'waiting_for_review' ? await awaitReviewedInvocation(held, context) : held;
    },
    ask: async question => {
      const parent = await ensureParent();
      const id = workflowActionApprovalIdV1(parent.recordId);
      const held = await context.deps.store.ensureIntent({
        key: workflowInvocationKey({ runId: context.runId, blockId: id, scope, attempt: 0 }),
        recordId: id, runId: context.runId,
        blockId: id, blockKind: 'wait', path: { blockId: id, scope }, parentKey: parent.key,
        memberOrdinal: '0', attempt: 0, acceptedAtMs: Date.now(), lifecycle: 'pending' });
      const waiting = held.lifecycle === 'pending'
        ? await enterReview({ key: held.key, lifecycle: 'waiting_for_review', result: question }, context) : held;
      return waiting.lifecycle === 'waiting_for_review' ? await awaitReviewedInvocation(waiting, context) : waiting;
    },
  };
}

async function executeWaitBlock(
  leaf: WorkflowWaitLeafV1, scope: WorkflowInvocationPath['scope'], frame: Frame,
  context: ExecutionContext, parentKey: string | undefined, memberOrdinal: string,
): Promise<void> {
  let row = await context.deps.store.readCurrent({ runId: context.runId, blockId: leaf.id, scope, memberOrdinal,
    ...(parentKey ? { parentKey } : {}) });
  if (row?.lifecycle === 'waiting_for_review') {
    row = await awaitReviewedInvocation(row, context);
    if (holdReadiness(row) === 'generate') throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
  }
  if (!row) {
    assertWorkflowAbortSignal(context);
    try {
      row = await context.deps.store.ensureIntent({ key: workflowInvocationKey({ runId: context.runId, blockId: leaf.id, scope, attempt: 0 }),
        recordId: context.deps.allocateInvocationRecordId(), runId: context.runId, blockId: leaf.id, blockKind: 'wait',
        path: { blockId: leaf.id, scope }, attempt: 0, memberOrdinal, ...(parentKey ? { parentKey } : {}), acceptedAtMs: Date.now(), lifecycle: 'pending',
        ...(context.structuralSequence ? {
          definitionRevision: context.structuralSequence.revision,
          expectedDefinitionRevision: context.structuralSequence.expectedDefinitionRevision,
        } : {}) });
    } catch (error) {
      // S29 refuses new slots after Pause/Stop; surface that control state.
      await reconcileAdmissionRefusal(context);
      throw error;
    }
  }
  if (row.lifecycle === 'pending') {
    const runtime = createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext);
    const input = leaf.input === undefined ? undefined : await materializeWorkflowStepInput({
      document: leaf.document, references: leaf.input, runtime,
    });
    let waitEndsAt = leaf.waitEndsAt;
    if (leaf.waitEndsAtFrom !== undefined) {
      const resolved = WorkflowWaitEndsAtV1Schema.safeParse(await resolveWorkflowValueReference(leaf.waitEndsAtFrom, runtime));
      if (!resolved.success) throw new WorkflowInputResolutionError('invalid_input');
      waitEndsAt = resolved.data;
    }
    const wait = projectWorkflowWaitMetadataV1(leaf, waitEndsAt);
    row = await enterReview({ key: row.key, lifecycle: 'waiting_for_review',
      input: { document: leaf.document, input: input ? [...input.values] : [], ...(input ? { renderedText: input.text } : {}) },
      ...(wait ? { wait } : {}),
      ...(leaf.result ? { resultContract: leaf.result } : {}) }, context);
  }
  if (row.lifecycle === 'waiting_for_review') row = await awaitReviewedInvocation(row, context);
  if (holdReadiness(row) === 'generate') throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
  if (workflowWaitDateSettlementReasonV1(row.lifecycle, row.wait)) return;
  requireHoldAnswer(row);
  const failure = persistedFailure(row, context.automationCause);
  if (failure) throw failure;
  if (row.lifecycle !== 'completed') throw new WorkflowRuntimeInterruption();
  if (row.review?.decision?.kind === 'use_result' && row.review.decision.update
    && !context.seed?.isSeeded(row.recordId)) {
    await context.deps.settleReviewUpdate?.(row);
  }
}

async function requireWorkflowWorkspace(
  resolution: WorkflowWorkspaceResolutionV1,
  row: WorkflowCoordinatorInvocation,
  context: ExecutionContext,
): Promise<WorkflowWorkspaceDescriptorV1> {
  if (!resolution.ok) {
    // Workflow frames publish through their container lifecycle owner.
    if (row.blockKind !== 'workflow') {
      await context.deps.store.commitFact({ key: row.key, lifecycle: 'needs_attention', reason: resolution.code,
        ...('refusal' in resolution ? { result: resolution.refusal } : {}),
      });
    }
    throw new WorkflowLeafFailure('interrupted', resolution.code);
  }
  return resolution.workspace;
}

async function resolveLeafWorkspace(
  leaf: Parameters<WorkflowWorkspaceResolver>[0]['step'],
  row: WorkflowCoordinatorInvocation,
  scope: WorkflowInvocationPath['scope'],
  frame: Frame,
  context: ExecutionContext,
  publishProjectWorkspaceWithAdmission?: true,
  ensurePersisted?: () => Promise<WorkflowCoordinatorInvocation>,
): Promise<{ workspace: WorkflowWorkspaceDescriptorV1; publishWithAdmission?: true }> {
  const frozen = context.materializedLeaves.find((candidate) => candidate.sourceKey === context.sourceKey && candidate.blockId === leaf.id);
  if (!frozen) throw new WorkflowLeafFailure('interrupted', 'target_unavailable');
  const resolveIndex = (reference: WorkflowValueReference) => resolveWorkflowValueReference(reference,
    createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext));
  if (context.seed && frozen.authoredWorkspace.kind === 'from_step') {
    const seeded = await createWorkflowProducerBinding({ runId: context.runId, store: context.seed.results, frame, resolveIndex })
      .resolve(frozen.authoredWorkspace.producer);
    if (seeded && context.seed.isSeeded(seeded.recordId)) throw new WorkflowExecutionSeedError('workflow_seed_custody_unavailable');
  }
  const selected = { ...leaf, execution: { ...leaf.execution, workspace: frozen.authoredWorkspace } };
  const resolution = await context.deps.resolveWorkspace({ runId: context.runId, definition: context.definition,
    step: selected, invocation: row, scope,
    producerBinding: createWorkflowProducerBinding({ runId: context.runId, store: context.deps.store, frame, resolveIndex }),
    resolveBaseRevision: resolveIndex,
    ...(publishProjectWorkspaceWithAdmission ? { publishProjectWorkspaceWithAdmission } : {}),
    ...(ensurePersisted ? { ensurePersisted } : {}),
    defaultWorkspaceOwner: await context.deps.store.readByLogicalInvocation(context.rootOwnerKey),
    ...(context.projectWorkspace ? { projectWorkspace: context.projectWorkspace } : {}) });
  if (!resolution.ok && ensurePersisted) row = await ensurePersisted();
  const workspace = await requireWorkflowWorkspace(resolution, row, context);
  if (row.blockKind === 'workflow') {
    const current = await context.deps.store.read(row.key);
    if (current?.container?.kind !== 'body') throw new WorkflowRuntimeInterruption();
    await context.deps.store.commitFact({ key: row.key, lifecycle: current.lifecycle,
      container: { ...current.container, frameProjectWorkspace: {
        ...current.container.frameProjectWorkspace, descriptor: workspace,
      } } });
  } else if (!resolution.publishWithAdmission) {
    if (ensurePersisted) row = await ensurePersisted();
    await context.deps.store.commitFact({ key: row.key, lifecycle: row.lifecycle, workspace: { descriptor: workspace } });
  }
  return { workspace, ...(resolution.publishWithAdmission ? { publishWithAdmission: true } : {}) };
}

async function executePublishedLeaf(
  block: WorkflowStep | WorkflowActionLeafV1 | Extract<WorkflowBlock, { kind: 'code' }>, scope: WorkflowInvocationPath['scope'], frame: Frame,
  context: ExecutionContext, parentKey: string | undefined, memberOrdinal: string,
  supplementalInputValues: readonly WorkflowJsonValue[] = [],
  recovery?: WorkflowAlertRecovery,
  alertNotice?: WorkflowAlertNotice,
  crossing?: WorkflowMetricInvestigationEvidenceV1,
  markOmitted?: () => void,
): Promise<void> {
  if (context.seed && !context.seed.shouldExecute({ blockId: block.id, scope })) return;
  const address = { runId: context.runId, blockId: block.id, scope, memberOrdinal, ...(parentKey ? { parentKey } : {}) };
  const prior = context.deps.onInvocationSettled ? await context.deps.store.readCurrent(address) : undefined;
  let retry = recovery ? undefined : block.retry;
  try {
    for (;;) {
      assertWorkflowAbortSignal(context);
      const select = block.kind === 'code' && !context.structuralSequence ? undefined : context.deps.store.selectDefinitionRevision;
      const selectionAddress = { sourceKey: context.sourceKey, blockId: block.id };
      const invocation = select ? await context.deps.store.readCurrent(address) : undefined;
      const selection = await select?.({ ...selectionAddress, invocation, sequenceRevision: context.structuralSequence?.revision });
      if (selection && await skipOmittedWorkflowMember(block, scope, context, parentKey, memberOrdinal, invocation, selection)) {
        markOmitted?.();
        return;
      }
      const settings = selection?.settings;
      const editedLeaf = selection?.leaf;
      const insertedLeaf = selection?.insertedLeaf;
      const pinnedBlock = settings ? projectWorkflowRunStepSettingsV1(block, settings) : block;
      const retrySettings = invocation && invocation.attempt > 0
        ? (await select?.({ ...selectionAddress, invocation: undefined }))?.settings : undefined;
      const selectedBlock = retrySettings && retrySettings.kind !== 'loop'
        ? { ...pinnedBlock, timeoutMs: retrySettings.timeoutMs } : pinnedBlock;
      const selectedContext: ExecutionContext = selection ? {
        ...context,
        selectedDefinitionRevision: selection.revision,
        agentEdited: selection.agentEdited,
        ...(settings ? { authoredDefinition: projectWorkflowRunDefinitionRevisionV1(context.authoredDefinition, [settings]) } : {}),
        ...(insertedLeaf ? { materializedLeaves: [...context.materializedLeaves, insertedLeaf],
          source: undefined, hasApprovedOperation: false }
          : editedLeaf ? { materializedLeaves: context.materializedLeaves.map(leaf => projectWorkflowRunEditedLeafV1(leaf, editedLeaf)) } : {}),
      } : context;
      retry = recovery || (selectedBlock.kind !== 'step' && selectedBlock.kind !== 'code' && selectedBlock.kind !== 'action')
        ? undefined : selectedBlock.retry;
      try {
        if (selectedBlock.kind === 'step') {
          await executeStepBlock(selectedBlock, scope, frame, selectedContext, parentKey, memberOrdinal, supplementalInputValues,
            selectedBlock.metricReaction?.crossingInputs ? undefined : crossing);
        } else if (selectedBlock.kind === 'code') await executeCodeBlock(selectedBlock, scope, frame, selectedContext, parentKey, memberOrdinal);
        else if (selectedBlock.kind === 'action') await executeActionBlock(selectedBlock, scope, frame, selectedContext,
          parentKey, memberOrdinal, recovery, alertNotice, settings?.kind === 'action' ? settings.literalInputs : undefined, crossing);
        else throw new Error('workflow_step_kind_mismatch');
        return;
      } catch (error) {
        if (error instanceof WorkflowStepRevisionChanged && !context.structuralSequence) continue;
        if (error instanceof WorkflowSessionAttentionInputUnavailable) {
          assertWorkflowAbortSignal(context);
          const consumer = await context.deps.store.readCurrent(address);
          if (!consumer) throw new WorkflowRuntimeInterruption();
          await context.deps.store.commitFact({ key: consumer.key, lifecycle: 'skipped',
            reason: error.skippedReason, reasonMessage: error.summary });
        }
        if (recovery || !(error instanceof WorkflowLeafFailure)) throw error;
        const failed = await context.deps.store.readCurrent(address);
        if (!failed || failed.lifecycle !== 'failed' || !isTransientWorkflowFailure(failed)) throw error;
        const currentSettings = block.kind !== 'code' ? (await select?.({ ...selectionAddress, invocation: undefined }))?.settings : undefined;
        if (currentSettings && block.kind !== 'code') retry = projectWorkflowRunStepLimitsV1(block, currentSettings).retry;
        if (failed.attempt + 1 >= (retry?.maxAttempts ?? 1)) throw error;
        assertWorkflowAbortSignal(context);
        await context.deps.store.admitReplacement({ kind: 'retry', prior: failed,
          recordId: deriveWorkflowReplacementId(['workflow.retry', context.runId, failed.recordId]) });
      }
    }
  } finally {
    // Existing failed/stopped rows were repaired before frontier traversal.
    const alreadyPublished = prior?.lifecycle === 'failed' || prior?.lifecycle === 'cancelled';
    if (context.deps.onInvocationSettled && (retry || !alreadyPublished)) {
      const settled = await context.deps.store.readCurrent(address);
      if (settled && (!alreadyPublished || settled.recordId !== prior?.recordId)
        && ['completed', 'failed', 'cancelled'].includes(settled.lifecycle)) {
        await context.deps.onInvocationSettled({ runId: context.runId, invocation: settled, ...(context.signal ? { signal: context.signal } : {}) });
      }
    }
  }
}

function isTransientWorkflowFailure(row: WorkflowCoordinatorInvocation): boolean {
  // An approval is settled by its own owner, including a refusal or a failed
  // approved execution. It cannot authorize a replacement.
  if (row.execution?.kind === 'action' && ActionApprovalRequestCreatedResultSchema.safeParse(row.execution.output).success) return false;
  if (row.reason === 'code_step_timeout' || row.reason === BROWSER_REQUEST_UNANSWERED) return true;
  const sessionFailure = row.runtimeIssueV1?.failureCause;
  const { kind } = classifyServerEndpointError({
    code: row.failureCause?.errorCode ?? sessionFailure?.providerErrorCode ?? row.reason,
    status: row.failureCause?.httpStatus ?? sessionFailure?.httpStatus,
  }, { allowMessageHeuristics: false });
  return kind === 'network' || kind === 'timeout' || kind === 'server_error';
}

async function executeCodeBlock(
  block: Extract<WorkflowBlock, { kind: 'code' }>, scope: WorkflowInvocationPath['scope'], frame: Frame,
  context: ExecutionContext, parentKey?: string, memberOrdinal = '0',
): Promise<void> {
  const address = { runId: context.runId, blockId: block.id, scope, memberOrdinal, ...(parentKey ? { parentKey } : {}) };
  let admitted = await context.deps.store.readCurrent(address);
  if (admitted?.lifecycle === 'waiting_for_review') {
    admitted = await awaitReviewedInvocation(admitted, context);
    if (holdReadiness(admitted) === 'generate') throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
  }
  if (admitted?.lifecycle === 'completed') {
    if (block.pauseForReview) requireHoldAnswer(admitted);
    return;
  }
  const pendingPreSpawnApproval = (admitted?.lifecycle === 'waiting_for_approval' || admitted?.lifecycle === 'needs_attention')
    && admitted.execution?.kind === 'action'
    ? ActionApprovalRequestCreatedResultSchema.safeParse(admitted.execution.output)
    : null;
  if (admitted) {
    const priorFailure = persistedFailure(admitted, context.automationCause);
    if (priorFailure) throw priorFailure;
    // A reclaimed in-flight Code invocation that already launched its worker may
    // have started side effects; settle as outcome_uncertain instead of relaunching.
    // A pre-spawn pending, needs_attention (e.g. workspace unavailable before launch),
    // or waiting_for_approval row with persisted pre-spawn approval never launched a Code worker.
    const launchedWorker = admitted.lifecycle === 'running'
      || (admitted.lifecycle !== 'pending' && admitted.lifecycle !== 'waiting_for_capacity' && admitted.lifecycle !== 'needs_attention' && !pendingPreSpawnApproval?.success);
    if (launchedWorker) {
      await context.deps.store.commitFact({
        key: admitted.key,
        lifecycle: 'outcome_uncertain',
        reason: 'outcome_uncertain',
      });
      throw new WorkflowLeafFailure('outcome_uncertain', 'outcome_uncertain');
    }
  }
  await context.deps.waitForNewWorkAdmission?.(context.signal);
  assertWorkflowAbortSignal(context);
  if (!admitted) {
    const key = workflowInvocationKey({ runId: context.runId, blockId: block.id, scope, attempt: 0 });
    admitted = await context.deps.store.ensureIntent({
      key,
      recordId: context.deps.allocateInvocationRecordId(),
      acceptedAtMs: Date.now(),
      runId: context.runId,
      blockId: block.id,
      blockKind: 'code',
      ...(context.selectedDefinitionRevision === undefined ? {} : { definitionRevision: context.selectedDefinitionRevision }),
      ...(context.structuralSequence && { expectedDefinitionRevision: context.structuralSequence.expectedDefinitionRevision }),
      path: { blockId: block.id, scope },
      attempt: 0,
      lifecycle: 'pending',
      ...(parentKey ? { parentKey } : {}),
      memberOrdinal,
    });
    if (admitted.lifecycle === 'completed') return;
    const priorFailure = persistedFailure(admitted, context.automationCause);
    if (priorFailure) throw priorFailure;
  }

  // Resolve the admitted leaf's selected workspace (never falling back to ambient daemon cwd).
  const frozenLeaf = context.materializedLeaves.find(
    (candidate) => candidate.sourceKey === context.sourceKey && candidate.blockId === block.id,
  );
  let workspace: WorkflowWorkspaceDescriptorV1;
  if (frozenLeaf) {
    const resolvedWs = await resolveLeafWorkspace(
      { id: block.id },
      admitted,
      scope,
      frame,
      context,
    );
    workspace = resolvedWs.workspace;
  } else {
    const resolution = await context.deps.resolveWorkspace({
      runId: context.runId,
      definition: context.definition,
      step: { id: block.id },
      invocation: admitted,
      scope,
      producerBinding: createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext).producerBinding,
      defaultWorkspaceOwner: await context.deps.store.readByLogicalInvocation(context.rootOwnerKey),
      ...(context.projectWorkspace ? { projectWorkspace: context.projectWorkspace } : {}),
    });
    workspace = await requireWorkflowWorkspace(resolution, admitted, context);
  }

  // Build requester-scoped Action context with frozen profile and role, and enforce
  // command-class admission/approval/Team-role policy once before spawning authored JS.
  const selectedLeaf = frozenLeaf
    ? resolveWorkflowAcceptedStepSelectionV1(frozenLeaf, frame.item?.value, context.inputs)
    : undefined;
  const approvalProfileId = selectedLeaf?.selection.approvalProfileId;
  const frozenRole = selectedLeaf?.role;

  let actionContext: WorkflowActionApprovalContext | undefined;
  if (context.deps.action) {
    const actionRequestId = createWorkflowActionRequestIdV1({
      runId: context.runId,
      logicalInvocationId: admitted.logicalInvocationRecordId ?? admitted.recordId,
      attempt: admitted.attempt,
    });
    const builtContext = await context.holds.track(() => context.deps.action!.buildContext({
      runId: context.runId,
      invocationRecordId: admitted!.recordId,
      authorization: context.authorization,
      source: context.source, sourceKey: context.sourceKey, frozenChildrenSavedBy: context.frozenChildrenSavedBy,
      agentEdited: context.agentEdited,
      triggerEventValues: frame.resultContext.triggerEventValues,
      workDepth: context.workDepth,
      workspace,
      ...(context.originSessionId ? { originSessionId: context.originSessionId } : {}),
      ...(context.origin ? { origin: context.origin } : {}),
      ...(context.automationCause ? { automationCause: context.automationCause } : {}),
      ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
      ...(frozenLeaf?.approvalProfileSource ? { workflowApprovalProfileSource: frozenLeaf.approvalProfileSource } : {}),
      startReviewedProfile: context.startReviewedProfiles?.get(block.id),
      ...(frozenRole ? { role: frozenRole } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    }));
    const rawActionContext: WorkflowActionApprovalContext = { ...builtContext, actionRequestId };
    actionContext = context.hasApprovedOperation === false
      ? withWorkflowStepAdmissionWitness(rawActionContext, { kind: 'absent_approved_operation', runId: context.runId })
      : rawActionContext;
    const awaitCodeApproval = async (approvalData: Readonly<{ artifactId: string; actionId?: string }>, requestId: string) => {
      if (!context.deps.action!.observeApproval) {
        await context.deps.store.commitFact({
          key: admitted!.key,
          lifecycle: 'failed',
          reason: 'approval_required',
        });
        throw new WorkflowLeafFailure('failed', 'approval_required', true);
      }
      const observed = await context.holds.track(() => context.deps.action!.observeApproval!({
        artifactId: approvalData.artifactId,
        actionRequestId: requestId,
        actionId: approvalData.actionId ?? 'machines.command.run',
        authorization: context.authorization,
        signal: context.signal ?? new AbortController().signal,
      }));
      assertWorkflowAbortSignal(context);
      if (!observed.ok) {
        await context.deps.store.commitFact({
          key: admitted!.key,
          lifecycle: 'failed',
          reason: observed.errorCode,
          reasonMessage: observed.error,
          ...('failureCause' in observed && observed.failureCause ? { failureCause: observed.failureCause } : {}),
        });
        throw new WorkflowLeafFailure('failed', observed.errorCode, true);
      }
    };
    if (pendingPreSpawnApproval?.success && admitted.execution?.kind === 'action') {
      const pendingApprovalRequestId = admitted.execution.actionRequestId;
      if (admitted.lifecycle !== 'waiting_for_approval') {
        admitted = await context.deps.store.commitFact({
          key: admitted.key,
          lifecycle: 'waiting_for_approval',
          reason: 'approval_required',
        });
      }
      await awaitCodeApproval(pendingPreSpawnApproval.data, pendingApprovalRequestId);
    } else {
      const codeApprovalInput = createWorkflowCodeStepCommandInputV1({ blockId: block.id, runId: context.runId,
        step: workflowBlockReferenceLabel(block), code: block.code });
      const action = context.deps.action!;
      const codeInvocation = admitted;
      const prepared = action.prepareCodeStep
        ? await action.prepareCodeStep(codeApprovalInput, actionContext, createWorkflowActionStepReview({
          context, scope, actionRecordId: codeInvocation.recordId, readParent: () => codeInvocation,
          ensureParent: async () => codeInvocation,
        }))
        : await context.holds.track(() =>
          action.executor.prepare('machines.command.run', codeApprovalInput, actionContext!, { resolveWorkflowApproval: true }));
      if (prepared?.kind === 'settled') {
        if (!prepared.result.ok) {
          await context.deps.store.commitFact({
            key: admitted.key,
            lifecycle: 'failed',
            reason: prepared.result.errorCode,
            reasonMessage: prepared.result.error,
            ...('failureCause' in prepared.result && prepared.result.failureCause
              ? { failureCause: prepared.result.failureCause }
              : {}),
          });
          throw new WorkflowLeafFailure('failed', prepared.result.errorCode, true);
        }
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(prepared.result.result);
        if (approval.success) {
          const localInputId = `workflow:${createHash('sha256').update(admitted.recordId).digest('hex')}:code`;
          admitted = await context.deps.store.commitFact({
            key: admitted.key,
            lifecycle: 'waiting_for_approval',
            reason: 'approval_required',
            execution: {
              kind: 'action',
              actionId: 'machines.command.run',
              actionRequestId,
              localInputId,
              input: codeApprovalInput,
              output: approval.data,
            },
          });
          await awaitCodeApproval(approval.data, actionRequestId);
        }
      }
    }
  }

  // Populate visible prior completed step/code/action outputs for `steps.<blockId>`,
  // resolving each outer frame's producers in their own owning frame.
  const priorReads: Array<{
    blockId: string;
    result: ReturnType<WorkflowProducerBinding['resolve']>;
  }> = [];
  const producerStore = context.seed?.results ?? context.deps.store;
  for (const prior of workflowStepsBeforeInvocation(address, frame)) {
    const result = readWorkflowProducerAtLocation(producerStore, { runId: context.runId, ...prior });
    // Attach a handler now so a later read may reject before its turn below.
    void result.catch(() => undefined);
    priorReads.push({ blockId: prior.blockId, result });
  }
  const stepsContext: Record<string, unknown> = {};
  for (const { blockId, result } of priorReads) {
    if (Object.hasOwn(stepsContext, blockId)) continue;
    const resolvedProducer = await result;
    if (resolvedProducer?.lifecycle === 'completed' && resolvedProducer.result !== undefined) {
      stepsContext[blockId] = resolvedProducer.result;
    }
  }

  const runtime = createResolutionRuntime(context.inputs, frame, producerStore, context.deps.sessionContext,
    undefined, undefined, context.automationCause);
  const selectedTest = context.seed?.kind === 'test_step' && context.seed.classify(address) === 'selected';
  const inputRuntime: WorkflowValueResolutionRuntime = selectedTest
    ? { ...runtime, missingTriggerEventValueCode: WORKFLOW_TEST_EVENT_VALUE_MISSING }
    : runtime;
  const resolvedInputs = await Promise.all(
    block.input.map((ref) => resolveWorkflowValueReference(ref, inputRuntime)),
  );
  // Other steps ask Home through their `admitting` fact. Code goes straight to
  // `running`, so a Pause that came during preparation is read here.
  await reconcileAdmissionRefusal(context);
  const ownedConnection = !context.deps.codeModeConnection && context.deps.action && actionContext
    ? createWorkflowCodeModeConnection({
        executor: context.deps.action.executor,
        context: actionContext,
        source: context.source,
        ...(context.deps.action.openCodeModeMcpBroker
          ? {
              openMcpBroker: async ({ context: brokerContext, signal, requestApproval }) =>
                await context.deps.action!.openCodeModeMcpBroker!({
                  directory: workspace.directory,
                  context: brokerContext,
                  signal,
                  ...(requestApproval ? { requestApproval } : {}),
                }),
            }
          : {}),
        ...(context.deps.action.observeApproval
          ? {
              observeApproval: async ({ artifactId, actionRequestId: nestedRequestId, actionId, signal }) =>
                await context.holds.track(() => context.deps.action!.observeApproval!({
                  artifactId,
                  actionRequestId: nestedRequestId,
                  actionId,
                  authorization: context.authorization,
                  signal,
                })),
            }
          : {}),
        onApprovalStateChange: async (state) => {
          await context.deps.store.commitFact({
            key: admitted!.key,
            lifecycle: state,
            ...(state === 'waiting_for_approval' ? { reason: 'approval_required' } : {}),
          });
        },
      })
    : undefined;
  const connection: ScriptToolConnection = context.deps.codeModeConnection
    ?? ownedConnection
    ?? UNAVAILABLE_WORKFLOW_CODE_MODE_CONNECTION;
  admitted = await context.deps.store.commitFact({
    key: admitted.key,
    lifecycle: 'running',
    ...(admitted.execution?.kind === 'action'
      ? { execution: { ...admitted.execution, output: { approved: true } } }
      : {}),
  });
  const firstEventValue = frame.resultContext.triggerEventValues?.[0];
  const trigger = firstEventValue === undefined ? null : {
    ...firstEventValue,
    values: block.input.flatMap((reference, index) => reference.kind === 'trigger_event'
      ? [{ event: reference.event, path: reference.path, value: resolvedInputs[index]! }]
      : []),
  };
  const codeResult = await context.holds.track(async () => {
    try {
      return await runWorkflowCodeStep({
        code: block.code,
        connection,
        placement: context.deps.codeModePlacement ?? 'machine',
        ...(context.deps.codeModeWorkspaceSource ? { workspaceSource: context.deps.codeModeWorkspaceSource } : {}),
        cwd: workspace.directory,
        input: resolvedInputs.length === 1 ? resolvedInputs[0] : resolvedInputs,
        steps: stepsContext,
        trigger,
        timeoutMs: block.timeoutMs,
        signal: context.signal,
      });
    } finally {
      try {
        await ownedConnection?.close?.();
      } catch (error) {
        logger.warn('[workflows] Code step broker cleanup failed; preserving step outcome', {
          runId: context.runId,
          blockId: block.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });
  if (!codeResult.ok) {
    if (codeResult.errorCode === 'cancelled') {
      const abort = classifyWorkflowAbort(context.signal);
      switch (abort) {
        case 'cancelled':
        case 'fail_stop':
          await context.deps.store.commitFact({
            key: admitted.key,
            lifecycle: 'cancelled',
            reason: abort === 'fail_stop' ? failStopCausalReason(context.signal) : 'cancelled',
          });
          throw new WorkflowControlBoundary('cancelled');
        case 'interrupted':
          throw new WorkflowRuntimeInterruption();
        case 'waiting_for_review':
          throw new WorkflowControlBoundary('waiting_for_review');
        case 'none':
          break;
      }
    }
    if (codeResult.sessionAttentionRefusal) {
      await trySettleStaleSessionAttentionFailure({
        ...codeResult.sessionAttentionRefusal, context, row: admitted, errorCode: codeResult.errorCode,
      });
    }
    const failed = await context.deps.store.commitFact({
      key: admitted.key,
      lifecycle: 'failed',
      reason: codeResult.errorCode,
      reasonMessage: codeResult.error,
      ...(codeResult.failureCause ? { failureCause: codeResult.failureCause } : {}),
    });
    if (isWorkflowCodeFailureSettledV1(codeResult.errorCode, codeResult.failureCause)) {
      throw persistedFailure(failed, context.automationCause)!;
    }
    throw new WorkflowLeafFailure('failed', codeResult.errorCode, true);
  }

  // Validate Code output against its declared result contract and honor ordinary review lifecycle.
  let committedOutput: WorkflowJsonValue = codeResult.output as WorkflowJsonValue;
  let validatedOk = true;
  let validationIssues: WorkflowProgressEnvelopeV1['validationIssues'];
  const { declared, effective } = resolveWorkflowCodeResultContract(block);
  if (declared?.kind === 'json' && !isWorkflowJsonObject(declared.schema)) {
    await context.deps.store.commitFact({
      key: admitted.key,
      lifecycle: 'failed',
      reason: 'schema_mismatch',
    });
    throw new WorkflowLeafFailure('failed', 'schema_mismatch', true);
  }
  if (declared !== undefined) {
    const validated = validateExecutionRunProfileResult(committedOutput, declared);
    if (validated.ok) {
      committedOutput = validated.value;
    } else {
      validatedOk = false;
      if ('issues' in validated && validated.issues) {
        validationIssues = [...validated.issues];
      }
    }
  }

  const reviewRequired = classifyWorkflowReviewEntryV1({
    mayEnterReview: true,
    pauseForReview: block.pauseForReview === true,
    isGeneration: false,
    inputCompleted: true,
    observation: { kind: validatedOk ? 'completed' : 'failed' },
  }) === 'waiting_for_review';
  if (!validatedOk && !reviewRequired) {
    await context.deps.store.commitFact({
      key: admitted.key,
      lifecycle: 'failed',
      reason: 'schema_mismatch',
      ...(validationIssues ? { validationIssues } : {}),
    });
    throw new WorkflowLeafFailure('failed', 'schema_mismatch', true);
  }
  if (reviewRequired) {
    admitted = await enterReview({
      key: admitted.key,
      lifecycle: 'waiting_for_review',
      ...(validatedOk
        ? { result: committedOutput, review: { resultSource: { kind: 'execution_input' as const } } }
        : { reason: 'schema_mismatch', ...(validationIssues ? { validationIssues } : {}) }),
      resultContract: effective,
    }, context);
    admitted = await awaitReviewedInvocation(admitted, context);
    if (holdReadiness(admitted) === 'generate') throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
    requireHoldAnswer(admitted);
    if (admitted.lifecycle !== 'completed') throw new WorkflowRuntimeInterruption();
    return;
  }

  const advances = canAdvanceCompletedFrontier(block, scope, context, parentKey, memberOrdinal);
  await context.deps.store.commitFact({
    key: admitted.key,
    lifecycle: 'completed',
    result: committedOutput,
    ...(advances ? { advanceFrontierTo: Number(memberOrdinal) + 1 } : {}),
  });
}

async function settleRetainedActionObservation(context: ExecutionContext, row: WorkflowCoordinatorInvocation): Promise<void> {
  const execution = row.execution;
  if (execution?.kind !== 'action' || !context.deps.settleActionObservation) return;
  try {
    await context.deps.settleActionObservation(execution, row.result ?? null);
  } catch {
    logger.warn('[workflows] Usage observation delivery failed after retaining the Action result', {
      runId: context.runId, blockId: row.blockId,
    });
  }
}

function createActionDeadline(timeoutMs: number, parent: AbortSignal | undefined) {
  const deadline = createPausableWorkflowDeadline('code_step_timeout');
  const signal = parent ? AbortSignal.any([parent, deadline.signal]) : deadline.signal;
  let dispatched = false;
  return {
    signal,
    assertActive: () => deadline.signal.throwIfAborted(),
    pause: deadline.pause,
    resume: () => { if (dispatched && !signal.aborted) deadline.resume(); },
    async run<T>(invoke: () => Promise<T>, settlesOnAbort = false): Promise<T | undefined> {
      if (signal.aborted) return undefined;
      const ending = Promise.withResolvers<undefined>();
      const onDeadline = () => ending.resolve(undefined);
      // Parent cancellation still lets the Action return its established cancellation receipt.
      deadline.signal.addEventListener('abort', onDeadline, { once: true });
      dispatched = true;
      deadline.resume(timeoutMs);
      try {
        return settlesOnAbort ? await invoke() : await Promise.race([invoke(), ending.promise]);
      } finally {
        dispatched = false;
        deadline.stop();
        deadline.signal.removeEventListener('abort', onDeadline);
      }
    },
  };
}

async function executeActionBlock(
  leaf: WorkflowActionLeafV1, scope: WorkflowInvocationPath['scope'], frame: Frame,
  context: ExecutionContext, parentKey?: string, memberOrdinal = '0', recovery?: WorkflowAlertRecovery, alertNotice?: WorkflowAlertNotice,
  editedLiterals?: Readonly<Record<string, WorkflowJsonValue>>,
  crossing?: WorkflowMetricInvestigationEvidenceV1,
): Promise<WorkflowJsonValue> {
  let row = await context.deps.store.readCurrent({ runId: context.runId, blockId: leaf.id, scope, memberOrdinal,
    ...(parentKey ? { parentKey } : {}) });
  if (row?.lifecycle === 'waiting_for_review') {
    row = await awaitReviewedInvocation(row, context);
    if (holdReadiness(row) === 'generate') throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
  }
  if (row?.lifecycle === 'completed') {
    if (leaf.pauseForReview) {
      // A recovery notice completes without an alarm result or a review.
      const completedRecovery = leaf.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID
        && isWorkflowSeriesCondition(leaf.onlyWhen) && row.execution?.kind === 'action'
        && row.result === undefined && row.review === undefined;
      if (!completedRecovery) requireHoldAnswer(row);
    }
    const result = row.result ?? null;
    return result;
  }
  const heldConsent = row?.lifecycle === 'needs_attention'
    && row.execution?.kind === 'action' && row.execution.actionId === leaf.actionId
    ? readWorkflowProjectSetupConsentHold(row.execution.actionId, row.execution.output) : null;
  const setupConsentHold = heldConsent !== null && row?.reason === heldConsent.code;
  let pendingApproval = row?.execution?.kind === 'action'
    ? ActionApprovalRequestCreatedResultSchema.safeParse(row.execution.output) : null;
  let approvalHold = pendingApproval?.success === true;
  let approvalSignal = context.signal;
  const recordApprovalReleased = async () => {
    if (row?.lifecycle !== 'waiting_for_approval') return;
    try {
      row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'running' });
    } catch (error) {
      logger.warn('[workflows] Action approval release publication failed', {
        runId: context.runId, invocationRecordId: row?.recordId,
        failureCause: projectActionFailureCauseV1(error, leaf.actionId),
      });
    }
  };
  if (row && !setupConsentHold) { const failure = persistedFailure(row, context.automationCause); if (failure) throw failure; }
  const missingCommand = isWorkflowBlockUnstarted(row)
    && readEmptyOptionalWorkflowCommandInputV1(leaf, context.definition, context.inputs);
  if (missingCommand) {
    await skipWorkflowBlock(leaf, scope, context, parentKey, memberOrdinal, 'missing_command',
      `No command was supplied for ${missingCommand}.`);
    return null;
  }
  const frozen = context.materializedLeaves.find((candidate) => candidate.sourceKey === context.sourceKey
    && candidate.blockId === leaf.id && candidate.kind === 'action');
  const actionId = frozen?.actionId;
  const builtinActionId = ActionIdSchema.safeParse(actionId);
  const contributedAction = parseQualifiedPluginActionId(actionId);
  if (!frozen?.actionContract || actionId !== leaf.actionId
    || (!builtinActionId.success && !contributedAction) || !context.deps.action) {
    throw new WorkflowLeafFailure('interrupted', 'target_unavailable');
  }
  let persisted = Boolean(row);
  const actionIntent = row ?? {
    key: workflowInvocationKey({ runId: context.runId, blockId: leaf.id, scope, attempt: 0 }),
    recordId: context.deps.allocateInvocationRecordId(),
    acceptedAtMs: Date.now(),
    runId: context.runId,
    blockId: leaf.id,
    blockKind: 'action' as const,
    path: { blockId: leaf.id, scope },
    attempt: 0,
    lifecycle: 'pending' as const,
    memberOrdinal,
    ...(parentKey ? { parentKey } : {}),
  };
  if (!row) {
    assertWorkflowAbortSignal(context);
    row = actionIntent;
  }
  const ensurePersisted = async (): Promise<WorkflowCoordinatorInvocation> => {
    if (persisted) return row!;
    assertWorkflowAbortSignal(context);
    try {
      row = await context.deps.store.ensureIntent({ ...actionIntent, blockKind: 'action', lifecycle: 'pending' });
      persisted = true;
      return row;
    } catch (error) {
      // S29 refuses new slots after Pause/Stop; surface that control state.
      await reconcileAdmissionRefusal(context);
      throw error;
    }
  };
  let workspace = row.workspace?.descriptor;
  let workspaceForAdmission: { descriptor: WorkflowWorkspaceDescriptorV1 } | undefined;
  let paidSourceUsage: readonly WorkflowPaidWorkSourceV1[] = [];
  const retainPaidWorkUsage = () => paidSourceUsage.length && row?.execution?.kind === 'action'
    ? { execution: { ...row.execution, output: WorkflowPaidWorkSourceOutputV1Schema.parse({
        paidWorkSourceUsage: [...paidSourceUsage],
      }) } } : {};
  let completed: Awaited<ReturnType<typeof resumeActionCompletionV1>> | undefined;
  const reportedUsage = () => completed?.usage ? { usage: completed.usage } : {};
  let reading: WorkflowCoordinatorInvocation['reading'];
  let listReading: WorkflowAddressedListReadingV1 | undefined;
  const projectDiscussionResult = (invocation: WorkflowCoordinatorInvocation, output: WorkflowJsonValue | undefined) =>
    projectDiscussionListResult(actionId, output, {
      runId: invocation.runId, invocationRecordId: invocation.recordId, invocationAttempt: String(invocation.attempt),
    });
  const projectSettledResult = (invocation: WorkflowCoordinatorInvocation, output: WorkflowJsonValue | undefined, succeeded: boolean) => {
    const discussion = projectDiscussionResult(invocation, output);
    const settled = projectSettledActionReadingV1(actionId, discussion.result, {
      declared: declaresWorkflowReadingReportV1(leaf),
      succeeded,
      input: invocation.execution?.kind === 'action' ? invocation.execution.input : undefined,
      invocation: { runId: invocation.runId, invocationRecordId: invocation.recordId, invocationAttempt: String(invocation.attempt) },
    });
    reading = settled.reading;
    listReading = succeeded ? discussion.listReading : undefined;
    return settled.result;
  };
  const fail = async (code: string, state: 'failed' | 'outcome_uncertain' = 'failed', collectable = false,
    result?: WorkflowJsonValue, failureCause?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause'], message?: string,
    capturedActionOutput?: WorkflowJsonValue, runtimeIssueV1?: WorkflowCoordinatorInvocation['runtimeIssueV1'], terminalFailure = false) => {
    if (!persisted) await ensurePersisted();
    if (actionId === REVIEW_START_ACTION_ID_V1 && code === EMPTY_REVIEW_REASON && scope.length === 0
      && !leaf.onFailure && !context.definition.onRunFailure?.length && !frame.readsPriorOutcomes
      && !runsAfterWorkflowFailure(leaf) && !runsAfterWorkflowFailure(readWorkflowSequenceMemberV1(frame.blocks, memberOrdinal, 1))) {
      // An unhandled empty Review can finish the Run before downstream steps
      // or the final output try to read a Review result that never existed.
      await context.deps.store.commitFact({ key: row!.key, lifecycle: 'skipped', reason: code,
        ...(message ? { reasonMessage: message } : {}) });
      throw new WorkflowFinishNoWorkTermination('no_work', message);
    }
    const details = isWorkflowJsonObject(result) ? result.details : undefined;
    // Keep the branch and Secret diagnosis supplied by removal settlement.
    if (row!.execution?.kind === 'action' && !(isWorkflowJsonObject(details) && typeof details.branchId === 'string')) {
      message = await retainedBranchRemovalMessage(context, actionId, row!.execution.input) ?? message;
    }
    row = await context.deps.store.commitFact({ key: row!.key, lifecycle: state, reason: code,
      ...(workspaceForAdmission ? { workspace: workspaceForAdmission } : {}),
      ...(capturedActionOutput !== undefined && row!.execution?.kind === 'action'
        ? { execution: { ...row!.execution, output: capturedActionOutput } } : {}),
      ...retainPaidWorkUsage(), ...reportedUsage(),
      ...(result === undefined ? {} : { result }), ...(failureCause === undefined ? {} : { failureCause }),
      ...(runtimeIssueV1 === undefined ? {} : { runtimeIssueV1 }),
      ...(reading === undefined ? {} : { reading }),
      ...(message === undefined ? {} : { reasonMessage: message }) });
    if (paidSourceUsage.length) await settleRetainedActionObservation(context, row);
    // An admitted Action keeps its failed/uncertain leaf for exact invocation recovery,
    // just like an admitted Session step; terminal Run failure forbids retry.
    if (terminalFailure) throw new WorkflowLeafFailure('failed', code, collectable, undefined, message, failureCause);
    const parentState = row.execution?.kind === 'action' ? persistedFailure(row, context.automationCause)!.state : state;
    const savedItemFailure = code === SAVED_CONTENT_AUTHORSHIP_REQUIRED ? failureCause : undefined;
    throw new WorkflowLeafFailure(parentState, code, collectable, undefined, savedItemFailure ? message : undefined, savedItemFailure);
  };
  let completionState: ActionCompletionStateV1 | undefined = row.execution?.kind === 'action'
    && (row.execution.awaitedRuns || row.execution.awaitedOperations || row.execution.awaitedWorkflows) && row.execution.output !== undefined
    ? { output: row.execution.output, ...(row.execution.awaitedRuns ? { awaitedRuns: row.execution.awaitedRuns } : {}),
      ...(row.execution.awaitedOperations ? { awaitedOperations: row.execution.awaitedOperations } : {}),
      ...(row.execution.awaitedWorkflows ? { awaitedWorkflows: row.execution.awaitedWorkflows } : {}) } : undefined;
  let observeMessageDelivery = row.execution?.kind === 'action'
    ? context.deps.action.observeMessageDelivery?.(row.execution, context.signal) : undefined;
  // Action Retry retains its previous attempt without the Agent-step recovery selection.
  if (row.lifecycle === 'pending' && row.recovery?.input.kind !== 'replacement'
    && row.previousAttemptRecordId && actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
    const previous = await context.deps.store.readByLogicalInvocation(row.previousAttemptRecordId);
    const retained = previous?.runId === row.runId
      ? readWorkflowRetainedRefusedMessage(previous, row.runId, row.previousAttemptRecordId) : undefined;
    if (retained && previous) {
      // Retry observes the original admitted input. Only the person's App can
      // renew their sign-in and put that exact message back on the Pending queue.
      observeMessageDelivery = context.deps.action.observeMessageDelivery?.(retained.execution, context.signal);
      assertWorkflowAbortSignal(context);
      row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'running', execution: retained.execution });
      if (!observeMessageDelivery) return await fail(previous.reason ?? 'resume_failed', 'failed', true,
        previous.result, previous.failureCause, previous.reasonMessage);
    }
  }
  // Settling a Review round twice changes nothing: a finished round is returned as it is.
  const settlesRoundAgain = row.lifecycle === 'admitting' && row.execution?.kind === 'action'
    && row.execution.actionId === REVIEW_SETTLE_ROUND_ACTION_ID_V1 && row.execution.output === undefined;
  const replayRunNow = readReplayedCheckRunNow(leaf, row);
  if (row.lifecycle !== 'pending' && row.lifecycle !== 'waiting_for_capacity' && !setupConsentHold && !completionState && !observeMessageDelivery && !approvalHold && !settlesRoundAgain && !replayRunNow) {
    if (row.lifecycle === 'admitting' && row.execution?.kind === 'action' && row.execution.actionId === actionId
      && !frozen.actionContract.completion && isWorkflowInlineAccountReadWithoutResult(row.execution)) {
      // Losing the read's result leaves a failed leaf. Resume may offer an
      // explicit retry through the existing control, without replay on reclaim.
      return await fail('action_failed', 'failed', true);
    }
    return await fail('outcome_uncertain', 'outcome_uncertain');
  }
  let captureResult: ((output: WorkflowJsonValue) => WorkflowJsonValue | undefined) | undefined;
  let targetPrepared = false;
  let settleCreateOnStop = false;
  const readTarget = (input: Record<string, WorkflowJsonValue>) => readWorkflowActionTarget(actionId, input);
  const readCaptureResult = (id: string) => context.deps.action!.prepareTargetAction
    ? context.holds.track(() => context.deps.action!.prepareTargetAction!(id)).then(prepared => prepared.captureResult)
    : context.deps.action!.prepareResultCapture?.(id);
  if (completionState && row.execution?.kind === 'action') {
    const target = readTarget(row.execution.input);
    captureResult = await readCaptureResult(target ? formatQualifiedPluginActionId(target) : actionId);
    targetPrepared = true;
  }
  let noRunsLaunched = false;
  let refusalBeforeEffect: WorkflowJsonValue | undefined;
  const spec = builtinActionId.success ? getActionSpec(builtinActionId.data) : undefined;
  let readOnlyAction = spec?.sideEffectClass === 'read';
  const prepareCompletion = async (invoked: ActionExecuteResult, serverId?: string | null) => {
    const declaration = frozen.actionContract!.completion ? spec?.completion : undefined;
    if (frozen.actionContract!.completion && !declaration) return await fail('outcome_uncertain', 'outcome_uncertain');
    // The admitted input selects the Home through the same Action declaration
    // used by dispatch; Workflow host context need not repeat that selector.
    const completionServerId = row!.execution?.kind === 'action'
      ? spec?.invocationServerIdForInput?.(row!.execution.input) ?? serverId : serverId;
    if (row!.execution?.kind === 'action') {
      const projection = projectWorkflowPaidWorkResult(row!.execution.actionId, row!.execution.input,
        invoked.ok ? invoked.result : invoked.details);
      if (projection?.billing && context.deps.settleActionObservation) paidSourceUsage = [projection.billing];
      if (projection?.kind === 'failure') {
        const { failure } = projection;
        invoked = invoked.ok ? { ok: false, errorCode: failure.code, error: 'reason' in failure && typeof failure.reason === 'string' ? failure.reason : failure.code, details: failure }
          : { ...invoked, details: projection.publicDetails };
      } else if (projection?.kind === 'result' && invoked.ok) {
        invoked = { ...invoked, result: projection.projected };
      }
    }
    const phase = prepareActionCompletionV1(declaration, invoked, { serverId: completionServerId ?? undefined,
      ...(row!.execution?.kind === 'action' ? { input: row!.execution.input } : {}) });
    if (phase.kind === 'awaiting' && row!.execution?.kind === 'action') {
      completionState = phase.state;
      row = await context.deps.store.commitFact({ key: row!.key, lifecycle: 'running', execution: { ...row!.execution, ...completionState } });
    } else if (phase.kind !== 'awaiting') {
      if (phase.kind === 'completed' && row!.execution?.kind === 'action') {
        const execution = { ...row!.execution, output: phase.value };
        observeMessageDelivery = context.deps.action!.observeMessageDelivery?.(execution, context.signal);
        if (observeMessageDelivery) {
          row = await context.deps.store.commitFact({ key: row!.key, lifecycle: 'running', execution });
          return;
        }
      }
      completed = phase;
      noRunsLaunched = phase.kind === 'failed' && 'noRunsLaunched' in phase && phase.noRunsLaunched === true;
      // For a top-level failure, completion only marks noRunsLaunched when the effect was refused.
      if (noRunsLaunched && !invoked.ok) {
        refusalBeforeEffect = { ok: false, errorCode: invoked.errorCode, error: invoked.error, effectAttempted: false };
      }
    }
  };
  if (row.lifecycle === 'pending' || row.lifecycle === 'waiting_for_capacity' || setupConsentHold || settlesRoundAgain || replayRunNow) {
    const authoredInput = omitWorkflowReadingReportInputV1(actionId, leaf.input);
    const needsMetricSeriesHistory = Object.values(authoredInput).some(binding =>
      listWorkflowActionFieldReferencesV1(binding).some(reference => reference.kind === 'metric_series_range' && reference.seasonality !== undefined));
    const metricSeriesAnchorMs = needsMetricSeriesHistory
      ? context.automationCause?.kind === 'trigger' && context.automationCause.triggerKind === 'schedule'
        ? context.automationCause.evidence.scheduledFor
        : (await context.deps.store.read(workflowInvocationKey({ runId: context.runId, blockId: '$root', scope: [], attempt: 0 })))?.acceptedAtMs
      : undefined;
    const resolution = createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext,
      undefined, context.deps.serverId, context.automationCause);
    const runtime = { ...resolution,
      ...(metricSeriesAnchorMs === undefined ? {} : { metricSeriesAnchorMs,
        // The alert that reads this series decides how far back it must reach, exactly as Backtest does.
        metricSeriesSeasonalities: listWorkflowMetricSeriesSeasonalities(workflowDefinitionInvocationBlocksV1(context.authoredDefinition), leaf.id) }) };
    // Consent, repeatable round settlement and keyed Run Now carry the input already admitted.
    // Preserve the original invocation's input and accepted Machine; no retry
    // attempt, reviewer decision or freshly resolved binding can change them.
    const heldInput = replayRunNow?.input ?? ((setupConsentHold || settlesRoundAgain) && row.execution?.kind === 'action' ? row.execution.input : undefined);
    let input: Record<string, WorkflowJsonValue> = { ...(heldInput ?? frozen.actionInput) };
    let authoredFields = heldInput ? [] : Object.entries(authoredInput);
    if (recovery && !heldInput) {
      // The recovery uses the same routing bindings without resolving any alarm content.
      const { channels, channelDestinations } = input;
      // Several alerts can end at one place, so the notice keeps the name the person gave this one.
      const alertName = leaf.input.title?.kind === 'literal' && typeof leaf.input.title.value === 'string'
        ? leaf.input.title.value : leaf.name;
      input = {
        ...(alertName ? { title: alertName } : {}),
        ...(channels === undefined ? {} : { channels }),
        ...(channelDestinations === undefined ? {} : { channelDestinations }) };
      authoredFields = authoredFields.filter(([field]) => field === 'channels' || field === 'channelDestinations');
    }
    const schema = frozen.actionContract.inputSchema;
    // A start whose Preset completed the input at admission keeps that input; only what was still open resolves now.
    const completedByPreset = frozen.admittedPresetSecretBindingsV1 !== undefined && Object.hasOwn(leaf.input, 'profileId');
    for (const [field, authoredBinding] of authoredFields) {
      if (completedByPreset && (!editedLiterals || !Object.hasOwn(editedLiterals, field))
        && !hasUnresolvedWorkflowValueV1(frozen.actionInput?.[field])) continue;
      // Frozen Review graphs required this result before prepare stopped writing it.
      const binding = actionId === REVIEW_START_ACTION_ID_V1 && field === 'newRoundCostConsent'
        && authoredBinding.kind === 'result' && authoredBinding.path?.length === 1 && authoredBinding.path[0] === field
        && authoredBinding.producer.blockId === 'prepare' && authoredBinding.producer.scope.kind === 'outer'
        && authoredBinding.producer.scope.levels === 1
        ? { ...authoredBinding, optional: true as const }
        : authoredBinding;
      try {
        const comparison = field === 'message' && binding.kind === 'text' ? alertNotice?.comparison : undefined;
        // A Watch message uses the reading selected for its notice.
        const fieldRuntime = comparison ? {
          ...runtime,
          resolveResultPath: (producer, path, missingPathCode, projection) =>
            sameStrictJsonValue(producer, comparison.producer) && sameStrictJsonValue(path, comparison.path)
              ? Promise.resolve(comparison.value)
              : runtime.resolveResultPath!(producer, path, missingPathCode, projection),
        } satisfies WorkflowValueResolutionRuntime : runtime;
        input[field] = await resolveWorkflowActionFieldBinding(binding, fieldRuntime, context.originSessionId,
          binding.kind === 'text' ? readWorkflowActionFieldTextEncodingV1(schema, field) : undefined);
      } catch (error) {
        if (error instanceof WorkflowSessionAttentionInputUnavailable) await ensurePersisted();
        if (!(error instanceof WorkflowInputResolutionError)) throw error;
        if (error.code === 'target_unavailable') return await fail(error.code);
        const missingValue = (binding.kind === 'trigger_event' || binding.kind === 'input') && error.code === 'missing_reference';
        const missingOptionalReference = (binding.kind === 'result' || binding.kind === 'session') && binding.optional
          && (error.code === 'missing_reference' || error.code === 'referenced_step_did_not_run');
        if (!missingValue && !missingOptionalReference) throw error;
        // An absent whole value is an omitted field; the frozen Action schema owns requiredness.
        delete input[field];
      }
    }
    if (!heldInput && actionId === REVIEW_SETTLE_ROUND_ACTION_ID_V1
      && context.materializedLeaves.some(leaf => leaf.kind === 'step' && leaf.sourceKey === context.sourceKey
        && readReviewTryItStepPlacementV1(leaf.blockId))) {
      const settlement = ReviewSettleRoundInputV1Schema.safeParse(input);
      if (settlement.success) {
        const terminal = await context.deps.store.listByLifecycle({ runId: context.runId,
          lifecycles: ['completed', 'failed', 'cancelled', 'outcome_uncertain'] });
        const { reviewRound, reviewerResults } = settlement.data;
        const missing = collectMissingReviewRoundOutcomes(reviewRound, collectReviewRoundOutcomes(settlement.data),
          terminal.map(projectWorkflowReviewRoundRow));
        if (missing.length) {
          input.reviewerResults = [...reviewerResults, StrictJsonValueSchema.parse({ reviewRound,
            perEngineOutcome: missing, reviewedFingerprint: null, commentIds: [],
          })];
        }
      }
    }
    const mappedRunNow = actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID ? leaf.metricReaction?.crossingInputs : undefined;
    let workflowRunNowInputs: WorkflowActionApprovalContext['workflowRunNowInputs'];
    if (mappedRunNow && Object.keys(mappedRunNow).length > 0) {
      if (crossing) workflowRunNowInputs = bindCheckCrossing(crossing, mappedRunNow);
      else if (replayRunNow) return await fail('outcome_uncertain', 'outcome_uncertain');
    }
    const actionRequestId = replayRunNow?.actionRequestId ?? createWorkflowActionRequestIdV1({ runId: context.runId,
      logicalInvocationId: row.logicalInvocationRecordId ?? row.recordId, attempt: row.attempt });
    if (!heldInput && crossing && leaf.metricReaction) {
      if (actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1 && leaf.metricReaction.crossingInputs) {
        input.scriptInput = bindCheckCrossing(crossing, leaf.metricReaction.crossingInputs);
      } else if (actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID) {
        input.idempotencyKey ??= actionRequestId;
      }
    }
    if (!heldInput && crossing && leaf.metricReaction && 'homeThreshold' in leaf.metricReaction
      && actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID) {
      const limit = crossing.limit ?? leaf.metricReaction.homeThreshold.threshold;
      input.message = formatWorkflowMetricNotice({
        kind: 'threshold', clock: 'utc',
        latest: { value: String(crossing.value), periodStart: crossing.period.from, periodEnd: crossing.period.to },
        threshold: { side: leaf.metricReaction.homeThreshold.direction,
          limit: new Intl.NumberFormat('en', workflowCheckNumberFormatOptions(limit)).format(limit) },
      }).body;
      if (crossing.link) input.open = crossing.link;
    }
    const noticeCopy = alertNotice?.copy;
    if (noticeCopy && !heldInput) {
      const notice = formatWorkflowMetricNotice({
        ...noticeCopy,
        saved: {
          title: typeof input.title === 'string' ? input.title : undefined,
          body: typeof input.message === 'string' ? input.message : undefined,
        },
      });
      if (noticeCopy.kind === 'recovery' || typeof input.title === 'string') input.title = notice.title;
      if (noticeCopy.kind === 'recovery' || noticeCopy.earlier?.length || typeof input.message === 'string') {
        input.message = notice.body;
      }
    }
    if (alertNotice?.missingUpdates && !heldInput) {
      const missing = formatWorkflowMetricMissingUpdatesNotice(typeof input.title === 'string' ? input.title : undefined);
      if (alertNotice.notice || noticeCopy) input.message = [input.message, missing.body].filter(Boolean).join('\n\n');
      else {
        input.title = missing.title;
        input.message = missing.body;
      }
    }
    if (alertNotice?.pendingMessage !== undefined && !heldInput) input.message = alertNotice.pendingMessage;
    const recoveryDestinations = recovery?.destinations;
    if (recovery && recoveryDestinations) {
      const chosen = NotificationsNotifyMeInputV1Schema.safeParse(input).data;
      const channelDestinations = chosen?.channelDestinations?.filter(choice => gotWorkflowAlert(recoveryDestinations, choice));
      let channels = chosen?.channels?.filter(channelId => gotWorkflowAlert(recoveryDestinations, { channelId }));
      // A first recovery with cleared routing uses all defaults. After partial delivery only the failed defaults are named.
      if (recovery.partial && channelDestinations === undefined && channels === undefined) {
        channels = recoveryDestinations.filter(choice => choice.destination === undefined).map(choice => choice.channelId);
      }
      if (recovery.partial && (channelDestinations ?? channels)?.length === 0) {
        await commitWorkflowAlertRecovery(recovery.observationKey, recovery.state, context);
        await skipWorkflowBlock(leaf, scope, context, parentKey, memberOrdinal, 'condition_false');
        return null;
      }
      if (channelDestinations) input.channelDestinations = channelDestinations;
      if (channels) input.channels = channels;
    }
    const startsAgent = isAgentStartActionV1(actionId);
    const projectsAgentSelection = !heldInput && startsAgent;
    const selected = projectsAgentSelection
      ? resolveWorkflowAcceptedStepSelectionV1(frozen, frame.item?.value, context.inputs) : frozen;
    const authored = startsAgent ? readAuthoredActionLeaf(context.authoredDefinition, leaf.id) ?? leaf : undefined;
    const defaults = context.authoredDefinition.defaults;
    let workflowDefaultSessionPresetId: string | undefined;
    if ((actionId === REVIEW_START_ACTION_ID_V1 || actionId === SUBAGENTS_DELEGATE_START_ACTION_ID_V1)
      && authored && authored.execution?.profileId === undefined && !Object.hasOwn(authored.input, 'launchProfileId')
      && typeof defaults.profileId === 'string' && selected.selection.profileId === defaults.profileId
      && selected.role?.runsAs.kind === 'session') {
      const engine = resolveWorkflowEngineSelectionV1({ defaults, step: authored.execution, inputs: context.inputs, itemValue: frame.item?.value });
      if (!engine || !('role' in engine)) workflowDefaultSessionPresetId = defaults.profileId;
    }
    let workflowAgentDefault: WorkflowActionApprovalContext['workflowAgentDefault'];
    if (projectsAgentSelection) {
      const resolvedBaseline = workspace
        ? { workspace, publishWithAdmission: undefined }
        : await resolveLeafWorkspace(leaf, row, scope, frame, context, !setupConsentHold ? true : undefined, ensurePersisted);
      const baseline = resolvedBaseline.workspace;
      workspace = baseline;
      if (resolvedBaseline.publishWithAdmission) workspaceForAdmission = { descriptor: baseline };
      if (!authored) return await fail('target_unavailable');
      const projected = resolveActionAgentStartRequestsV1({ actionId, input,
        context: { executionRunTargetMachineId: baseline.machineId, workflowDefaultSessionPresetId }, baseline,
        effectiveSelection: { selection: selected.selection,
          inheritsPermissionMode: workflowActionInheritsRunPermissionModeV1(authored),
          overrideEngine: workflowActionSelectionOverridesEngineV1(context.authoredDefinition.defaults,
            authored.execution, selected.role !== undefined) } });
      if (!projected.ok) return await fail(projected.errorCode, 'failed', true);
      const effective = StrictJsonValueSchema.safeParse(projected.effectiveInput);
      if (!effective.success || !isWorkflowJsonObject(effective.data)) return await fail('invalid_input', 'failed', true);
      if (workflowActionAwaitsAgentV1(actionId, input, selected.selection)) {
        workflowAgentDefault = { actionId, fields: Object.keys(effective.data).filter(key => !Object.hasOwn(input, key)) };
      }
      input = effective.data;
    }
    const browserFields = readWorkflowBrowserDefaultFieldsV1(actionId, leaf.input);
    const ownsBrowserOpen = actionId === BROWSER_VIEW_OPEN_ACTION_ID_V1 && browserFields.includes('browserSessionId');
    if (!heldInput && browserFields.length > 0) {
      const invocationId = context.browserRun.invocationId;
      const browserAccountId = context.deps.browserAccountId;
      const browserSessionId = workflowBrowserSessionId(invocationId, browserAccountId);
      if (browserFields.includes('browserSessionId')
        && (!browserAccountId || readBrowserSurfaceSessionAccountIdV1(browserSessionId) !== browserAccountId)) {
        return await fail('target_unavailable');
      }
      const defaults = {
        browserSessionId, viewId: invocationId,
        commandId: actionRequestId, automationRequestId: actionRequestId,
        requesterRef: { kind: 'workflow', id: invocationId },
      };
      for (const field of browserFields) input[field] = defaults[field];
      const browserProfileId = context.authoredDefinition.defaults.browserProfileId ?? context.suiteBrowserProfileId;
      if (ownsBrowserOpen && browserProfileId !== undefined && input.engineOverride !== 'userBrowser'
        && !Object.hasOwn(leaf.input, 'profileId')) {
        input.profileId = browserProfileId;
      }
    }
    if (!isWorkflowJsonObject(schema)) return await fail('invalid_input', 'failed', true);
    if (!heldInput) {
      const field = leaf.report?.previousSampleInput;
      if (field && actionId === ACTION_INVOKE_ACTION_ID_V1 && input.requiredReadOnly === true && isWorkflowJsonObject(input.input)) {
        const { [field]: _authoredSample, ...operands } = input.input;
        input = { ...input, input: operands };
        const sampleInput = input;
        const prior = scope.length === 0 && context.automationCause?.kind === 'trigger'
          ? await context.holds.track(() => context.deps.readPriorWorkflowActionLook?.(leaf.id, actionId, sampleInput, field)) : undefined;
        const reading = WorkflowReadingV1Schema.safeParse(prior?.result);
        if (reading.success && 'nextSample' in reading.data && reading.data.nextSample !== undefined) {
          input.input = { ...operands, [field]: reading.data.nextSample };
        }
      }
      if (actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1) {
        // Workflow pickers pin a shared resource revision. The Browser Action names that pin revision.
        const selection = SharedSavedSecretReferenceSelectionV1Schema.safeParse(input.savedSecretReference);
        if (selection.success) input.savedSecretReference = { ref: selection.data.ref, revision: selection.data.resourceRevision };
      }
      input = completeActionSchemaConditionalInput(schema, projectWorkflowReadingReportInputV1(leaf, input));
    }
    const validation = heldInput && actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1
      ? { ok: RunBrowserSecretFillRequestV1Schema.safeParse(input).success }
      : validateExecutionRunProfileResult(input, { kind: 'json', schema });
    if (!validation.ok) {
      await ensurePersisted();
      await context.deps.store.commitFact({ key: row.key, lifecycle: 'failed', reason: 'invalid_input',
        ...('issues' in validation && validation.issues
          ? { validationIssues: validation.issues.map(({ pointer, message }) => ({ pointer, message })) } : {}) });
      throw new WorkflowLeafFailure('failed', 'invalid_input', true);
    }
    // Preserve the original Inbox occurrence before Notify can write it. The Action keeps this Run's own admission.
    if (alertNotice?.retainRequest && typeof input.message === 'string') {
      await alertNotice.retainRequest({ id: actionRequestId, message: input.message });
    }
    const resolvedWorkspace = workspace ? { workspace, publishWithAdmission: undefined }
      : await resolveLeafWorkspace(leaf, row, scope, frame, context,
        !setupConsentHold ? true : undefined, ensurePersisted);
    const actionWorkspace = resolvedWorkspace.workspace;
    workspace = actionWorkspace;
    if (resolvedWorkspace.publishWithAdmission) workspaceForAdmission = { descriptor: actionWorkspace };
    input = projectWorkflowFiniteActionInputV1({ machineId: actionWorkspace.machineId, actionId, input });
    if (actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 && !heldInput) {
      const resolved = await context.deps.action?.resolveBrowserFill?.(input, row.recordId, actionWorkspace.machineId);
      if (!resolved) return await fail('target_unavailable');
      const { sessionId: _sessionId, submit: _submit, ...bound } = resolved;
      input = bound;
    }
    const target = readTarget(input);
    const localInputId = replayRunNow?.localInputId ?? `workflow:${createHash('sha256').update(row.recordId).digest('hex')}:action`;
    const invocationRecordId = row.recordId;
    const declaration = leaf.canvasDiscussionPublication;
    const canvasDiscussion = declaration && context.source?.kind === 'catalog' && !context.inCancelCleanup
      ? await resolveWorkflowCanvasDiscussionCreation(declaration, runtime.producerBinding, frame) : undefined;
    if (declaration && !canvasDiscussion) return await fail('discussion_workflow_producer_mismatch', 'failed', true);
    const admittedStartDepth = readWorkflowAcceptedActionStartDepthV1({ machineId: actionWorkspace.machineId,
      workspaceTarget: { project: actionWorkspace }, workDepth: context.workDepth }, selected);
    const machineSetupAppBlockIds = actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1
      ? projectMachineSetupAcceptedAppBlockIds(input, context.materializedLeaves) : undefined;
    const conversation = leaf.execution?.conversation;
    let actionSessionId: string | undefined;
    let admittedTaskStart: InternalTaskStartAdmissionV1 | undefined;
    if (conversation?.kind === 'from_step') {
      const session = await resolveCompletedProducerSession(runtime.producerBinding, conversation.producer);
      if (!session) return await fail('target_unavailable');
      actionSessionId = session.sessionId;
      if (builtinActionId.success && builtinActionId.data === INTERNAL_TASK_TRANSITION_ACTION_ID_V1 && isWorkflowJsonObject(input.claim)
        && input.claim.kind === 'take' && !frame.resultContext.seed?.isSeeded(session.row.recordId)) {
        admittedTaskStart = session.row.workspace?.creationIntent?.taskStart;
      }
    }
    const targetId = target ? formatQualifiedPluginActionId(target) : actionId;
    const localDatabase = actionId === LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1 && Object.hasOwn(input, 'runDatabase');
    const suiteDatabaseSetup = target !== undefined && isInWorkflowSuiteSetup(frame, context, actionIntent.path);
    if (localDatabase) {
      captureResult = output => isWorkflowJsonObject(output) ? readRunDatabaseStartOutput(output) : undefined;
    } else if (suiteDatabaseSetup) {
      captureResult = await context.holds.track(() => context.deps.action!.prepareResultCapture?.(targetId));
    }
    const capturesSuiteDatabase = (localDatabase || suiteDatabaseSetup) && captureResult !== undefined;
    const runSignal = context.signal;
    const storageSignal = context.deps.storageSignal;
    // Once dispatched, only the suite create can finish settling past Stop.
    // The worker still owns its lifetime and can interrupt it on shutdown.
    const createLifetime = runSignal && capturesSuiteDatabase ? new AbortController() : undefined;
    using stopListener = runSignal && createLifetime ? addAbortListener(runSignal, () => {
      if (!settleCreateOnStop || !stopsWorkflowOwnedWork(runSignal)) createLifetime.abort(runSignal.reason);
    }) : undefined;
    const actionSignal = createLifetime && storageSignal
      ? AbortSignal.any([createLifetime.signal, storageSignal]) : createLifetime?.signal ?? runSignal;
    const deadline = leaf.timeoutMs === undefined ? undefined : createActionDeadline(leaf.timeoutMs, actionSignal);
    const effectSignal = deadline?.signal ?? actionSignal;
    const confidentialFill = actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1;
    if (confidentialFill && deadline) approvalSignal = deadline.signal;
    const recordApprovalHold = async (approval: ActionApprovalRequestCreatedResult) => {
      if (!confidentialFill) deadline?.assertActive();
      if (row?.execution?.kind !== 'action') throw new Error('workflow_invocation_fact_conflict');
      row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'waiting_for_approval', reason: 'approval_required',
        execution: { ...row.execution, output: approval } });
      // Give the existing observer the exact receipt even when Stop raced its creation.
      if (!confidentialFill) assertWorkflowAbortSignal(context);
    };
    const reviewVerification = await resolveWorkflowReviewVerification(leaf, runtime);
    // The request id names the trusted status producer in this Run's own lexical frame.
    // An input, a seeded result, or a classifier output cannot waive the answer review.
    const attention = readSessionAttentionRunCauseV1(context.automationCause);
    const statusBinding = attention && actionId === SESSION_USER_ACTION_ANSWER_ACTION_ID_V1
      ? readTriggeringAttentionStatusProducer(leaf.input.requestId) : undefined;
    const statusProducer = statusBinding ? await runtime.producerBinding.resolve(statusBinding) : undefined;
    const triggeringQuestionApprovalProfileId = attention && actionId === SESSION_STATUS_GET_ACTION_ID_V1
      && input.evaluateTriggeringQuestion === true
      ? readTriggeringQuestionApprovalProfileId(context, leaf.id, selected.selection.approvalProfileId)
      : undefined;
    const triggeringQuestionDecision = statusProducer?.lifecycle === 'completed'
      && !frame.resultContext.seed?.isSeeded(statusProducer.recordId)
      && statusProducer.execution?.kind === 'action' && statusProducer.execution.actionId === SESSION_STATUS_GET_ACTION_ID_V1
      && statusProducer.execution.input.evaluateTriggeringQuestion === true && isWorkflowJsonObject(statusProducer.result)
      && statusProducer.result.triggeringQuestionDecision !== undefined
      ? ApprovalProfileSessionAttentionDecisionV1Schema.parse(statusProducer.result.triggeringQuestionDecision)
      : undefined;
    const automaticDeploymentOwners = readAutomaticDeploymentOwnersForWorkflowAction(frozen, actionId, input);
    const boardSourceReceipts: Promise<WorkflowPaidWorkSourceV1 | undefined>[] = [];
    const browserSessionId = readBrowserPreparationTarget(actionId, input);
    const preparation = browserSessionId ? selectBrowserPreparation(context.browserPreparationScope, browserSessionId) : undefined;
    const suiteRules = actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set
      ? inheritedBrowserPreparation(context.browserPreparationScope) : undefined;
    const retainBrowserRules: WorkflowBrowserActionContext['retain'] = (finish, read, browserSessionId, inherit) => {
      context.dispatchedBrowserSets.set(invocationRecordId, inherit);
      context.browserRun.rulesFinishes.set(invocationRecordId, { finish, read, browserSessionId });
    };
    const baseActionContext = await context.holds.track(() => context.deps.action!.buildContext({ runId: context.runId, invocationRecordId, authorization: context.authorization,
      source: context.source, sourceKey: context.sourceKey, frozenChildrenSavedBy: context.frozenChildrenSavedBy,
      agentEdited: context.agentEdited,
      triggerEventValues: frame.resultContext.triggerEventValues,
      startReviewedProfile: context.startReviewedProfiles?.get(leaf.id),
      readFinishedSteps: async () => context.deps.store.listByLifecycle({ runId: context.runId, lifecycles: ['completed'] }),
      workDepth: context.workDepth, workspace: actionWorkspace, ...(context.originSessionId ? { originSessionId: context.originSessionId } : {}),
      ...(context.origin ? { origin: context.origin } : {}),
      ...(context.automationCause ? { automationCause: context.automationCause } : {}),
      ...(selected.selection.approvalProfileId === undefined ? {} : { approvalProfileId: selected.selection.approvalProfileId }),
      ...(frozen.approvalProfileSource ? { workflowApprovalProfileSource: frozen.approvalProfileSource } : {}),
      ...(selected.role ? { role: selected.role } : {}),
      ...(selected.inputRoles ? { inputRoles: selected.inputRoles } : {}),
      ...(effectSignal ? { signal: effectSignal } : {}) }));
    let approvalProjection: Promise<string | undefined> | undefined;
    const workflowPlanSave = context.planSaveStart && projectWorkflowPlanSave({
      ...context.planSaveStart, actionId, runId: context.runId,
      invocationRecordId: row.logicalInvocationRecordId ?? row.recordId,
    });
    const builtActionContext: WorkflowActionApprovalContext = {
      ...omitPullRequestGithubStepOwnership(baseActionContext, context.source, actionId, input), actionRequestId,
      ...(workflowRunNowInputs === undefined ? {} : { workflowRunNowInputs }),
      ...(workflowPlanSave ? { workflowPlanSave } : {}),
      ...(actionId === DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 && leaf.id === WORKFLOW_VISITOR_REGISTER_BLOCK_V1
        ? { readWorkflowVisitorVersionChoices: async save => {
            const [list, previews] = await Promise.all([
              runtime.resolveResult({ blockId: 'visitor-list', scope: { kind: 'current' } }),
              runtime.resolveResult({ blockId: 'visitor-site-previews', scope: { kind: 'current' } }),
            ]);
            return readWorkflowVisitorVersionChoicesV1(save, list, previews);
          } } : {}),
      browserRequestRulesRun: { workspace: actionWorkspace,
        ...(context.observeOutsideServiceOrigin ? { observeOutsideServiceOrigin: context.observeOutsideServiceOrigin } : {}),
        ...(context.sourceKey === '$root' && context.answerRecording ? { answerRecording: context.answerRecording } : {}),
        ...(suiteRules ? { suiteRules } : {}),
        ...(ownsBrowserOpen ? { automaticBrowser: context.browserRun.automatic } : {}),
        retain: retainBrowserRules,
      },
      ...(requiresBrowserPreparation(preparation) ? { preparedBrowserRules: preparation.rules } : {}),
      ...(context.deps.settleActionObservation && actionId === REPORTS_BOARD_DIGEST_ACTION_ID_V1
        ? { retainBoardDigestSourceUsage: (usage: Promise<WorkflowPaidWorkSourceV1 | undefined>) => { boardSourceReceipts.push(usage); } } : {}),
      ...(reviewVerification ? { reviewVerification } : {}),
      ...(admittedTaskStart ? { admittedTaskStart } : {}),
      ...(triggeringQuestionApprovalProfileId !== undefined ? { triggeringQuestionApprovalProfileId } : {}),
      ...(triggeringQuestionDecision ? { triggeringQuestionDecision } : {}),
      ...automaticDeploymentOwners,
      ...(capturesSuiteDatabase ? {
        retainDeploymentBranchProject: async (providerProjectId: string) => {
          if (row?.execution?.kind !== 'action') throw new Error('workflow_invocation_fact_conflict');
          if (row.execution.deploymentBranchProjectId !== providerProjectId) {
            row = await context.deps.store.commitFact({ key: row.key, lifecycle: row.lifecycle,
              execution: { ...row.execution, deploymentBranchProjectId: providerProjectId } });
          }
        },
      } : {}),
      ...(actionId === REVIEW_START_ACTION_ID_V1 && context.sourceKey === '$root' && context.workflowReviewDocument
        ? { workflowReviewDocument: context.workflowReviewDocument } : {}),
      ...(actionId === REVIEW_START_ACTION_ID_V1 && context.reviewEngineAdmissionReads
        ? { reviewEngineAdmissionReads: context.reviewEngineAdmissionReads() } : {}),
      ...(selected.admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1: selected.admittedPresetSecretBindingsV1 } : {}),
      ...(actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && typeof input.profileId === 'string'
        && frozen.actionInput?.profileId === input.profileId && selected.selection.profileRevision
        ? { admittedWorkflowSessionPreset: { profileId: input.profileId, revision: selected.selection.profileRevision } } : {}),
      ...(actionSessionId === undefined ? {} : { defaultSessionId: actionSessionId }),
      ...(target ? readWorkflowStepSecretsFact({ source: context.source, authoredDefinition: context.authoredDefinition,
        path: { blockId: leaf.id, scope }, actionId: formatQualifiedPluginActionId(target), input, readInputSchema: () => schema }) : {}),
      ...readWorkflowStepComputerFact({ ...frame.resultContext, input }),
      ...(target ? { workflowActionApprovalHold: {
        actionRequestId,
        onRequested: (artifactId: string) => {
          // A branch waiting for approval has no accepted provider work to settle.
          settleCreateOnStop = false;
          if (runSignal?.aborted) createLifetime?.abort(runSignal.reason);
          deadline?.pause();
          return recordApprovalHold({ kind: 'approval_request_created', actionId: 'action.invoke', artifactId });
        },
        onApproved: () => {
          settleCreateOnStop = capturesSuiteDatabase;
          deadline?.resume();
          approvalProjection = recordApprovalReleased().then(() => undefined);
        },
      } } : {}),
      ...(machineSetupAppBlockIds ? { machineSetupAppBlockIds } : {}),
      ...(workflowAgentDefault ? { workflowAgentDefault } : {}),
      ...(workflowDefaultSessionPresetId === undefined ? {} : { workflowDefaultSessionPresetId }),
      ...(admittedStartDepth === undefined ? {} : { agentStartWorkDepth: admittedStartDepth,
        agentStartWorkspaceWrites: resolveWorkspaceWritesV1(baseActionContext.agentStartWorkspaceWrites, selected.role?.workspaceWrites) }) };
    // Review preparation proves the exact invocation even for a named Review without Session bindings.
    if (frozen.sessionAuthorityBindings?.length || (builtinActionId.success && isWorkflowReviewSessionScopeAction(builtinActionId.data))) {
      await ensurePersisted();
    }
    let stepAdmissionWitness: WorkflowStepAdmissionWitness | undefined = context.hasApprovedOperation === false
      ? { kind: 'absent_approved_operation', runId: context.runId }
      : !persisted
        ? { kind: 'unpersisted_prepare', runId: context.runId }
        : undefined;
    const nativeActionId = builtinActionId.success ? builtinActionId.data : undefined;
    const approvalAwareContext: WorkflowActionApprovalContext = nativeActionId === undefined ? builtActionContext : {
      ...builtActionContext,
      ...(nativeActionId === REVIEW_START_ACTION_ID_V1 && context.deps.createReviewPermissionRequestStore
        ? {
            executionRunInitialLocalInputId: localInputId,
            executionRunPermissionRequestStore: context.deps.createReviewPermissionRequestStore(row.key),
          }
        : {}),
      onActionApprovalAccepted(artifactId) {
        builtActionContext.onActionApprovalAccepted?.(artifactId);
        approvalProjection = approvalProjection?.then(async recordedId => {
          if (recordedId === artifactId) await recordApprovalReleased();
          return recordedId;
        });
      },
      operationOwnerUpdate: {
        update(update) {
          builtActionContext.operationOwnerUpdate?.update(update);
          const approval = update.progress?.approval;
          if (update.progress?.phase === 'waiting_for_approval' && approval?.actionId === nativeActionId) deadline?.pause();
          else if (update.progress && update.progress.phase !== 'waiting_for_approval') deadline?.resume();
          if (!approvalProjection && row?.lifecycle === 'admitting'
            && update.progress?.phase === 'waiting_for_approval'
            && approval?.actionId === nativeActionId) {
            // The Action owner installs the blocking waiter and runs the effect.
            // Retain its exact receipt on this invocation before publishing settlement.
            approvalProjection = recordApprovalHold(approval).then(() => approval.artifactId).catch(error => {
              logger.warn('[workflows] Native approval hold publication failed', {
                runId: context.runId, invocationRecordId,
                failureCause: projectActionFailureCauseV1(error, nativeActionId),
              });
              return undefined;
            });
          }
        },
      },
    };
    let admittedCanvasDiscussion = false;
    // A partial recovery only retries the destinations that missed the first recovery.
    const admittedListItems = row.execution?.kind === 'action' ? row.execution.noticeListItems : undefined;
    const privateNotice = admittedListItems
      ? { kind: 'list' as const, items: admittedListItems }
      : alertNotice?.notice;
    const routedNotice = recovery?.partial ? undefined : privateNotice;
    const tracksInbox = actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID
      && leaf.onlyWhen !== undefined && isWorkflowSeriesCondition(leaf.onlyWhen)
      && context.automationCause?.kind === 'trigger';
    const inbox: { written?: WorkflowCheckToldNoticeV1 } = {};
    const noticeActionContext = routedNotice || tracksInbox
      ? withWorkflowPrivateNotice(approvalAwareContext, actionRequestId, routedNotice,
        tracksInbox ? notice => { inbox.written = notice; } : undefined)
      : approvalAwareContext;
    const actionContext: WorkflowActionApprovalContext = withWorkflowStepAdmissionWitness(noticeActionContext,
      context.hasApprovedOperation === false && !context.deps.resolveActionStepWitness
        ? stepAdmissionWitness! : () => stepAdmissionWitness,
      canvasDiscussion === undefined ? undefined : () => admittedCanvasDiscussion
        ? { machineId: actionWorkspace.machineId, creation: canvasDiscussion } : undefined);
    const cause = context.automationCause;
    if (isSessionAttentionResponseActionId(actionId) && cause?.kind === 'trigger'
      && cause.triggerKind === 'sessionLifecycle' && cause.evidence.event === 'userActionRequired') {
      // Immediate settlement and approval replay use the same bound Session operand.
      const sessionId = resolveSessionIdFromInput(input, actionContext);
      if (sessionId !== null) input = { ...input, sessionId };
    }
    // Qualified plugin Actions consume the same host front door and approval
    // contract as every other contributed Action; workflow custody stays here.
    const action = context.deps.action;
    const requiresReadOnly = !builtinActionId.success && context.workSuggestionReadActions?.get(leaf.id) === actionId;
    const prepared = builtinActionId.success && action.prepareStep
      ? await action.prepareStep(builtinActionId.data, input, actionContext, createWorkflowActionStepReview({
        context, scope, actionRecordId: actionIntent.recordId, readParent: () => persisted ? row : undefined,
        ensureParent: ensurePersisted,
      }))
      : await context.holds.track(() => builtinActionId.success
        ? action.executor.prepare(builtinActionId.data, input, actionContext)
        : action.executor.prepare('action.invoke', { action: contributedAction, input,
          ...(requiresReadOnly ? { requiredReadOnly: true } : {}) }, actionContext));
    if (prepared.kind === 'settled' && !prepared.result.ok) {
      await trySettleStaleSessionAttentionFailure({
        actionId, context, row, input, ensurePersisted, errorCode: prepared.result.errorCode,
      });
      const offline = prepared.result.errorCode === 'machine_unavailable'
        || prepared.result.failureCause?.errorCode === 'machine_unavailable';
      return await fail(offline ? 'machine_unavailable' : prepared.result.errorCode, 'failed', true,
        undefined, prepared.result.failureCause,
        offline ? "The target Machine was offline; Retry when it's back."
          : prepared.result.error === prepared.result.errorCode ? undefined : prepared.result.error);
    }
    await context.deps.waitForNewWorkAdmission?.(context.signal);
    assertWorkflowAbortSignal(context);
    // Read the same declaration used by public approval presentation. The live
    // prepared invocation retains its admitted operand; correspondence is display
    // data and must never become a secret-bearing replay input.
    let targetDefinition: unknown;
    if (context.deps.action.prepareTargetAction) {
      const preparedTarget = await context.holds.track(() => context.deps.action!.prepareTargetAction!(targetId, actionContext, suiteDatabaseSetup));
      if (preparedTarget.setupRefusal) {
        const { code, message } = preparedTarget.setupRefusal;
        return await fail(code, 'failed', true, undefined, undefined, message);
      }
      if (!localDatabase && !suiteDatabaseSetup) captureResult = preparedTarget.captureResult;
      targetDefinition = preparedTarget.definition;
    } else if (!localDatabase && !suiteDatabaseSetup) {
      captureResult = await context.deps.action.prepareResultCapture?.(targetId);
    }
    targetPrepared = true;
    if (target && (targetDefinition === undefined || targetDefinition === null)) {
      const preparedDescription = await context.holds.track(() => context.deps.action!.executor.prepare('action.spec.get',
        { id: targetId }, actionContext));
      const described = preparedDescription.kind === 'ready'
        ? await context.holds.track(() => preparedDescription.invocation.run()) : preparedDescription.result;
      if (!described.ok) return await fail(described.errorCode, 'failed', true, undefined, described.failureCause);
      targetDefinition = isWorkflowJsonObject(described.result) ? described.result.actionSpec : null;
    }
    const nativePrivatePaths = spec ? readActionSecretInputPaths(spec, input, { includeInactive: true }) : [];
    let privatePaths = nativePrivatePaths;
    if (target) {
      const definition = ActionDefinitionV1Schema.safeParse(targetDefinition);
      if (!definition.success) return await fail('target_unavailable', 'failed', true);
      readOnlyAction = definition.data.sideEffectClass === 'read';
      const targetPrivatePaths = readActionSecretInputPaths(definition.data, contributedAction ? input : input.input,
        { includeInactive: true });
      privatePaths = [...nativePrivatePaths,
        ...(contributedAction ? targetPrivatePaths : targetPrivatePaths.map(path => `input.${path}`))];
    }
    let presentedInput = input;
    if (target || privatePaths.length > 0) {
      const projection = projectTargetActionApprovalInput(input, privatePaths);
      if (!isWorkflowJsonObject(projection?.input)) return await fail('invalid_input', 'failed', true);
      presentedInput = projection.input;
    }
    const execution = { kind: 'action' as const, actionId, actionRequestId, localInputId, input: presentedInput,
      ...(admittedTaskStart ? { admittedTaskStart } : {}),
      ...(canvasDiscussion ? { canvasDiscussionCreation: canvasDiscussion } : {}),
      ...(privateNotice?.kind === 'list' ? { noticeListItems: [...privateNotice.items] } : {}) };
    // Only a confirmed admission authorizes this dispatch.
    const definitionRevision = readPinnedWorkflowStepRevision(row) === undefined
      ? context.selectedDefinitionRevision : undefined;
    let refusal: unknown;
    const admit = async () => {
      try {
        // A Home Stop action is written with the admission fact, before effect dispatch.
        if (!persisted && workflowActionOnStop(execution.actionId, execution.input)) await ensurePersisted();
        if (!persisted || !row) {
          row = await context.deps.store.ensureIntent({
            ...actionIntent,
            blockKind: 'action',
            lifecycle: 'admitting',
            execution,
            ...(definitionRevision !== undefined ? { definitionRevision, ...(context.structuralSequence && {
              expectedDefinitionRevision: context.structuralSequence.expectedDefinitionRevision,
            }) } : {}),
            ...(workspaceForAdmission ? { workspace: workspaceForAdmission } : {}),
          });
          persisted = true;
        } else {
          row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'admitting', execution,
            ...(definitionRevision !== undefined ? { definitionRevision, ...(context.structuralSequence && {
              expectedDefinitionRevision: context.structuralSequence.expectedDefinitionRevision,
            }) } : {}),
            ...(workspaceForAdmission ? { workspace: workspaceForAdmission } : {}) });
        }
      } catch (error) {
        if (error instanceof WorkflowStepRevisionChanged
          || (error instanceof WorkflowInputResolutionError && error.code === 'workflow_input_too_large')) throw error;
        // S29 refuses `admitting` after Pause/Stop. Nothing was dispatched, so
        // park on that control state; otherwise a lost ACK stays uncertain.
        await reconcileAdmissionRefusal(context);
        if (!persisted || readOnlyAction) {
          const loaded = await context.deps.store.readCurrent({
            runId: context.runId, blockId: leaf.id, scope, memberOrdinal, ...(parentKey ? { parentKey } : {}),
          });
          if (loaded) {
            row = loaded;
            persisted = true;
          }
        }
        refusal = error;
        throw error;
      }
    };
    try {
      // A read has no effect to repeat, so its admission is asked again once the Home answers.
      await (readOnlyAction ? exchangeAfterHomeReconnect(context.deps.homeReadConnection, context.signal, admit) : admit());
    } catch (error) {
      assertWorkflowAbortSignal(context);
      if (error instanceof WorkflowInputResolutionError && error.code === 'workflow_input_too_large') {
        // The durable owner rejects this exact typed capacity error before the
        // fact transport. Attempted writes, including lost ACKs, stay uncertain.
        return await fail(error.code, 'failed', true);
      }
      if (error !== refusal || !persisted) throw error;
      return await fail('outcome_uncertain', 'outcome_uncertain');
    }
    await context.deps.waitForNewWorkAdmission?.(context.signal);
    assertWorkflowAbortSignal(context);
    if (browserSessionId && !await prepareWorkflowBrowser(context, frame, browserSessionId, preparation)) {
      assertWorkflowAbortSignal(context);
      return await fail(BROWSER_REQUEST_RULES_UNSUPPORTED, 'failed', true);
    }
    stepAdmissionWitness = (!context.inCancelCleanup && row.lifecycle === 'admitting'
      ? context.deps.resolveActionStepWitness?.({ recordId: row.recordId, context: actionContext })
      : undefined) ?? (context.hasApprovedOperation === false
      ? { kind: 'absent_approved_operation', runId: context.runId } : undefined);
    admittedCanvasDiscussion = canvasDiscussion !== undefined && row.lifecycle === 'admitting';
    settleCreateOnStop = capturesSuiteDatabase;
    const invoked = await context.holds.track(async () => {
      try {
        if (prepared.kind === 'settled') return prepared.result;
        // An Ask returned at the deadline still belongs to this invocation.
        return deadline ? await deadline.run(() => prepared.invocation.run(), confidentialFill) : await prepared.invocation.run();
      }
      catch (error) {
        return parseActionExecuteFailure(error) ?? { ok: false as const, errorCode: 'action_failed', error: 'action_failed',
          failureCause: projectActionFailureCauseV1(error, actionId) };
      } finally {
        admittedCanvasDiscussion = false;
        stepAdmissionWitness = undefined;
      }
    });
    if (inbox.written) {
      const readingRoot = await readWorkflowCheckRoot(context);
      const root = readingRoot?.root;
      if (root?.checkReading && !root.checkReading.told) {
        // Keep the Inbox outcome before completing this step can advance the resume frontier.
        await context.deps.store.commitFact({ key: root.key, lifecycle: root.lifecycle,
          checkReading: { ...root.checkReading, told: inbox.written } });
      }
    }
    const recordedNativeApprovalId = await approvalProjection;
    if (invoked === undefined) {
      assertWorkflowAbortSignal(context);
      return await fail('code_step_timeout', 'failed', true, undefined, undefined, `Action step timed out after ${leaf.timeoutMs}ms.`);
    }
    if (boardSourceReceipts.length) {
      paidSourceUsage = (await Promise.all(boardSourceReceipts)).filter(usage => usage !== undefined);
    }
    const settlingStoppedCreation = settleCreateOnStop && stopsWorkflowOwnedWork(context.signal);
    if (!settlingStoppedCreation && !recordedNativeApprovalId && !invoked.ok
      && invoked.failureCause?.phase === APPROVAL_ORIGIN_SESSION_READ_PHASE && isActionRefusedBeforeEffectV1(invoked)) {
      // Recovery reads the same pre-effect fact from the retained Action output.
      return await fail(invoked.errorCode, 'failed', true, undefined, invoked.failureCause, invoked.error, {
        ok: false, errorCode: invoked.errorCode, error: invoked.error, effectAttempted: false,
      });
    }
    if (!settlingStoppedCreation && !invoked.ok && invoked.errorCode === 'action_failed') {
      // A failed read cannot leave an unknown mutation. Keep it interrupted so
      // the person can Retry, while writes retain their no-replay uncertainty.
      const failure = prepareActionCompletionV1(undefined, invoked);
      if (readOnlyAction) {
        return await fail('action_failed', 'failed', true,
          failure.kind === 'failed' && 'value' in failure ? failure.value : undefined, invoked.failureCause);
      }
      return await fail('outcome_uncertain', 'outcome_uncertain', false,
        failure.kind === 'failed' && 'value' in failure ? failure.value : undefined, invoked.failureCause);
    }
    if (!settlingStoppedCreation && !invoked.ok && isActionOutcomeUnknownErrorCodeV1(invoked.errorCode)) {
      // Retaining the native diagnosis does not establish whether its effect occurred.
      const failure = prepareActionCompletionV1(undefined, invoked);
      return await fail(invoked.errorCode, 'outcome_uncertain', false,
        failure.kind === 'failed' && 'value' in failure ? failure.value : undefined, invoked.failureCause);
    }
    const consent = readWorkflowProjectSetupConsentHold(actionId, invoked.ok ? invoked.result : invoked);
    if (consent) {
      row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'needs_attention', reason: consent.code,
        execution: { ...execution, output: consent },
        ...(!invoked.ok && invoked.failureCause !== undefined ? { failureCause: invoked.failureCause } : {}) });
      throw new WorkflowLeafFailure('interrupted', consent.code);
    }
    const approval = invoked.ok ? ActionApprovalRequestCreatedResultAnswerSchema.safeParse(invoked.result) : null;
    if (approval?.success) {
      // The approval owner owns execution. Retain its exact correspondence before
      // observing settlement; reclaim joins the same receipt and never re-invokes.
      if (approval.data.artifactId !== recordedNativeApprovalId) await recordApprovalHold(approval.data);
      pendingApproval = approval;
      approvalHold = true;
    } else {
      await prepareCompletion(invoked, actionContext.serverId);
    }
  }
  if (approvalHold && pendingApproval?.success && row.execution?.kind === 'action') {
    const target = readTarget(row.execution.input);
    if (!targetPrepared) {
      captureResult = await readCaptureResult(target ? formatQualifiedPluginActionId(target) : actionId);
      targetPrepared = true;
    }
    if (!workspace) return await fail('outcome_uncertain', 'outcome_uncertain');
    const approvalExecution = row.execution;
    const observeApproval = context.deps.action.observeApproval;
    let settlement: Awaited<ReturnType<typeof readWorkflowActionApprovalSettlement>>;
    if (observeApproval) {
      // The exact receipt owner can observe the admitted child even when the
      // public approval view is unavailable to the Run's host.
      const observed = await context.holds.track(() => observeApproval({
        artifactId: pendingApproval.data.artifactId, actionRequestId: approvalExecution.actionRequestId,
        actionId: pendingApproval.data.actionId, authorization: context.authorization, onApproved: recordApprovalReleased,
        ...(target && row?.lifecycle === 'waiting_for_approval' ? { workflowTarget: {
          runId: context.runId, qualifiedActionId: formatQualifiedPluginActionId(target),
        } } : {}),
        signal: approvalSignal ?? new AbortController().signal,
      }));
      assertWorkflowAbortSignal(context);
      if (approvalSignal?.aborted) return await fail('code_step_timeout', 'failed', true);
      if (!observed.ok && isActionOutcomeUnknownErrorCodeV1(observed.errorCode)) {
        return await fail(observed.errorCode, 'outcome_uncertain', false, undefined, observed.failureCause);
      }
      const phase = prepareActionCompletionV1(undefined, observed);
      if (phase.kind === 'completed') settlement = { kind: 'completed', result: phase.value };
      else if (phase.kind === 'failed') {
        const failure: Extract<ActionCompletionResult, { kind: 'failed' }> = phase;
        settlement = failure.errorCode === 'approval_result_held' ? { kind: 'completed', result: {}, resultHeld: true } : { kind: 'failed', code: failure.errorCode,
          result: failure.value, failureCause: failure.failureCause, message: failure.error };
      } else return await fail('outcome_uncertain', 'outcome_uncertain');
    } else {
      const actionContext: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
        actionCaller: { kind: 'host' }, ...(context.signal ? { signal: context.signal } : {}) };
      settlement = await context.holds.track(() => readWorkflowActionApprovalSettlement({ runId: context.runId, execution: approvalExecution,
        read: async artifactId => {
          const prepared = await context.deps.action!.executor.prepare('approval.request.get', { artifactId }, actionContext);
          const observed = prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
          return observed.ok ? observed.result : null;
        } }));
    }
    if (!settlement || settlement.kind === 'unresolved') throw new WorkflowControlBoundary('paused', settlement?.code ?? 'approval_unavailable');
    if (settlement.kind === 'outcome_uncertain') {
      return await fail(settlement.code, 'outcome_uncertain', false, undefined, settlement.failureCause);
    }
    if (settlement.kind === 'failed') {
      const result = projectSettledResult(row, settlement.result, false);
      await trySettleStaleSessionAttentionFailure({
        actionId,
        context,
        row,
        errorCode: settlement.code,
        resultValue: result,
      });
      return await fail(settlement.code, 'failed', true, result, settlement.failureCause, settlement.message);
    }
    const completionContext = frozen.actionContract.completion ? await context.deps.action.buildContext({
      runId: context.runId, invocationRecordId: row.recordId, authorization: context.authorization,
      source: context.source,
      workDepth: context.workDepth, workspace, ...(context.origin ? { origin: context.origin } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    }) : undefined;
    await prepareCompletion(settlement.resultHeld ? { ok: false, errorCode: 'approval_result_held', error: 'approval_result_held' }
      : { ok: true, result: settlement.result }, completionContext?.serverId);
  }
  if (observeMessageDelivery) {
    const observe = observeMessageDelivery;
    const observed = await context.holds.track(async () => {
      if (!stopsWorkflowOwnedWork(context.signal)) {
        try {
          return await exchangeAfterHomeReconnect(context.deps.homeReadConnection, context.signal, () => observe());
        } catch (error) {
          if (!stopsWorkflowOwnedWork(context.signal)) throw error;
        }
      }
      return await observe({ cancel: true, snapshotAtMs: Date.now() });
    });
    if (observed.kind === 'completed' || observed.kind === 'failed' && observed.result !== undefined) {
      // The Action's ordinary output reader applies the Workflow's failure rule.
      completed = { kind: 'completed', value: observed.result ?? null };
    } else if (observed.kind === 'cancelled') {
      completed = { kind: 'cancelled', errorCode: 'cancelled' };
    } else {
      completed = { kind: 'observation_pending', errorCode: 'code' in observed && observed.code
        ? observed.code : 'session_input_terminal_observation_unavailable' };
    }
  }
  const stoppingBeforeObservation = stopsWorkflowOwnedWork(context.signal);
  const cleanupStep = context.cleanupStep;
  const { cancelOperation, observeOperation } = context.deps.action ?? {};
  const isStoppingOperation = () => cleanupStep?.signal.aborted === true && !cleanupStep.parentSignal?.aborted;
  let observedStoppedOperation = false;
  const observeExactOperation = observeOperation && (async (operation: ActionCompletionOperation) => {
    if (!cancelOperation || !isStoppingOperation()) {
      try {
        return await observeOperation(operation, { signal: context.signal });
      } catch (error) {
        if (!cancelOperation || !isStoppingOperation()) throw error;
      }
    }
    // A stopped wait only detaches the observer. Stop the retained Operation
    // and read its terminal result while the enclosing cleanup still owns it.
    const signal = cleanupStep?.parentSignal;
    assertWorkflowAdmissionSignal(signal);
    const response = await cancelOperation(operation, { signal });
    if (response.kind !== 'requested' && response.kind !== 'already_settled') {
      throw new Error('action_operation_cancellation_unavailable');
    }
    const observed = await observeOperation(operation, { signal, terminalOnly: true });
    observedStoppedOperation = true;
    return observed;
  });
  const stopBeforeOperationWait = completionState?.awaitedOperations?.length && cancelOperation && isStoppingOperation();
  if (completionState && (!stoppingBeforeObservation || stopBeforeOperationWait)) {
    if (!stopBeforeOperationWait) assertWorkflowAbortSignal(context);
    if (!workspace || !builtinActionId.success) return await fail('outcome_uncertain', 'outcome_uncertain');
    const observationWorkspace = workspace;
    const completionActionId = builtinActionId.data;
    const completionExecution = row.execution;
    const workflowObservationContext = completionState.awaitedWorkflows ? await context.deps.action!.buildContext({
      runId: context.runId, invocationRecordId: row.recordId, authorization: context.authorization,
      source: context.source,
      workDepth: context.workDepth, workspace: observationWorkspace, ...(context.origin ? { origin: context.origin } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    }) : undefined;
    completed = await context.holds.track(() => resumeActionCompletionV1({ actionId: completionActionId,
      completion: frozen.actionContract!.completion, state: completionState,
      ...(completionExecution?.kind === 'action' ? { context: { input: completionExecution.input } } : {}),
      resolveDeclaration: () => getActionSpec(completionActionId).completion,
      ...(observeExactOperation ? { observeOperation: observeExactOperation } : {}),
      ...(context.deps.action!.observeWorkflow && workflowObservationContext ? { observeWorkflow: async (workflow: ActionCompletionWorkflow) =>
        await context.deps.action!.observeWorkflow!(workflow, workflowObservationContext) } : {}),
      observeRun: async (run) => await context.deps.action!.observeRun(run, { workspace: observationWorkspace, ...(context.signal ? { signal: context.signal } : {}) }) }));
  }
  // The one-shot call may have returned exact launch ids after this claim was
  // interrupted. Preserve that correspondence before stopping observation.
  if (stoppingBeforeObservation && !observedStoppedOperation && row.execution?.kind === 'action') {
    const output = completed?.value;
    const capture = settleCreateOnStop && completed?.kind === 'completed' ? captureResult?.(completed.value) : undefined;
    const uncertainCreation = settleCreateOnStop && capture === undefined && (
      context.deps.storageSignal?.aborted
      || (isWorkflowJsonObject(output) && output.status === 'outcome_unknown')
      || (completed && completed.kind !== 'completed' && isActionOutcomeUnknownErrorCodeV1(completed.errorCode))
    );
    if (uncertainCreation) {
      row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'cancelled', retainStoppedActionSettlement: true,
        execution: row.execution, ...projectStoppedBranchCreation(row.execution, completed) });
    } else if (settleCreateOnStop && completed && completed.kind !== 'completed') {
      row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'cancelled', retainStoppedActionSettlement: true,
        execution: row.execution, reason: completed.errorCode,
        ...(completed.kind === 'failed' ? { reasonMessage: completed.error,
          ...(completed.failureCause === undefined ? {} : { failureCause: completed.failureCause }) } : {}) });
    } else if (completed?.kind === 'completed' && (getWorkflowActionOutputKindV1(actionId) !== 'command'
      || WorkflowMachineCommandOutputV1Schema.safeParse(completed.value).success)) {
      const { result } = projectDiscussionResult(row, completed.value);
      row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'cancelled',
        ...(settleCreateOnStop ? { retainStoppedActionSettlement: true } : {}),
        execution: { ...row.execution, output: capture ?? result },
        ...retainPaidWorkUsage(), result });
      await settleRetainedActionObservation(context, row);
    } else if (paidSourceUsage.length) {
      // A paid receipt independently proves that the provider accepted work.
      row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'cancelled', ...retainPaidWorkUsage(),
        ...(completed?.kind === 'failed' ? { reason: completed.errorCode,
          ...(completed.value === undefined ? {} : { result: completed.value }),
          ...(completed.failureCause === undefined ? {} : { failureCause: completed.failureCause }) } : {}) });
      await settleRetainedActionObservation(context, row);
    }
  }
  if (!completed) {
    assertWorkflowAbortSignal(context);
    return await fail('outcome_uncertain', 'outcome_uncertain');
  }
  // The command owner confirms cancellation with its exact terminal output.
  // Native launch failures can carry details while their execution remains unknown.
  if (getWorkflowActionOutputKindV1(actionId) === 'command' && completed.kind === 'failed'
    && completed.errorCode === 'command_cancelled' && completed.value !== undefined
    && WorkflowMachineCommandOutputV1Schema.safeParse(completed.value).success
    && classifyWorkflowAbort(context.signal) === 'cancelled' && row.execution?.kind === 'action') {
    await context.deps.store.commitFact({ key: row.key, lifecycle: 'cancelled',
      reason: completed.errorCode, execution: { ...row.execution, output: completed.value }, result: completed.value,
      ...(completed.failureCause === undefined ? {} : { failureCause: completed.failureCause }) });
  }
  if (observedStoppedOperation && completed.kind !== 'outcome_uncertain') {
    assertWorkflowAdmissionSignal(cleanupStep?.parentSignal);
  } else {
    assertWorkflowAbortSignal(context);
  }
  const result = completed.kind === 'outcome_uncertain' || completed.kind === 'observation_pending'
    ? completed.value : projectSettledResult(row, completed.value, completed.kind === 'completed');
  const settledBrowserId = row.execution?.kind === 'action' && completed.kind !== 'cancelled'
    ? projectExternalActionBrowserSessionIdV1(actionId, row.execution.input) : undefined;
  if (settledBrowserId && !runsAfterWorkflowFailure(leaf)) {
    const miss = await readUnrecordedBrowserFailure(context, frame, settledBrowserId);
    if (miss) {
      assertWorkflowAbortSignal(context);
      return await fail(miss.reason, 'failed', true, undefined, undefined, miss.reasonMessage);
    }
  }
  const completionConsent = completed.kind === 'failed'
    ? readWorkflowProjectSetupConsentHold(actionId, result) : null;
  if (completionConsent && row.execution?.kind === 'action') {
    row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'needs_attention', reason: completionConsent.code,
      execution: { ...row.execution, output: result },
      ...(completed.kind === 'failed' && completed.failureCause !== undefined ? { failureCause: completed.failureCause } : {}) });
    throw new WorkflowLeafFailure('interrupted', completionConsent.code);
  }
  const cancel = async (code: string, value?: WorkflowJsonValue,
    failureCause?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause'], message?: string): Promise<never> => {
    row = await context.deps.store.commitFact({ key: row!.key, lifecycle: 'cancelled', reason: code,
      ...retainPaidWorkUsage(), ...reportedUsage(), ...(value === undefined ? {} : { result: value }),
      ...(reading ? { reading } : {}),
      ...(failureCause === undefined ? {} : { failureCause }), ...(message === undefined ? {} : { reasonMessage: message }) });
    if (paidSourceUsage.length) await settleRetainedActionObservation(context, row);
    throw new WorkflowLeafFailure('cancelled', code);
  };
  if (completed.kind === 'cancelled') return await cancel(completed.errorCode, result);
  if (completed.kind === 'observation_pending') {
    await context.deps.store.commitFact({ key: row.key, lifecycle: 'needs_attention', reason: completed.errorCode,
      ...(completed.observationOutput !== undefined && row.execution?.kind === 'action'
        ? { execution: { ...row.execution, output: completed.observationOutput } } : {}), ...retainPaidWorkUsage() });
    throw new WorkflowLeafFailure('interrupted', completed.errorCode);
  }
  // The approved effect ran and its private result stayed with the person, so the step completes without one.
  const resultHeld = completed.kind === 'failed' && completed.errorCode === 'approval_result_held';
  if (resultHeld) completed = { kind: 'completed', value: {} };
  if (completed.kind !== 'completed') {
    await trySettleStaleSessionAttentionFailure({
      actionId,
      context,
      row,
      errorCode: completed.errorCode,
      resultValue: completed.kind === 'failed' ? result : undefined,
    });
    // Declaring Actions need evidence of a refusal, non-creation or terminal operation.
    const collectable = completed.kind === 'failed'
      && (!frozen.actionContract.completion || noRunsLaunched || completed.terminalFailure === true || completionState !== undefined);
    const reviewFailure = actionId === REVIEW_SETTLE_ROUND_ACTION_ID_V1 && isWorkflowJsonObject(result) ? result : undefined;
    const runtimeIssue = reviewFailure && SessionRuntimeIssueV1Schema.safeParse(reviewFailure.runtimeIssueV1);
    return await fail(completed.errorCode, collectable ? 'failed' : 'outcome_uncertain', collectable,
      runtimeIssue?.success ? reviewFailure?.details : result, completed.kind === 'failed' ? completed.failureCause : undefined,
      completed.kind === 'failed' ? completed.error : undefined, refusalBeforeEffect,
      runtimeIssue?.success ? runtimeIssue.data : undefined, completed.kind === 'failed' && completed.terminalFailure === true);
  }
  // A paired teardown needs its private capture even when the Workflow rejects the result.
  const capturedOutput = !resultHeld && result !== undefined ? captureResult?.(result) : undefined;
  const failOutputSchema = () => fail('schema_mismatch', 'failed', false, undefined, undefined, undefined, capturedOutput);
  const outputSchema = readWorkflowActionOutputSchemaV1(frozen.actionContract);
  if (!isWorkflowJsonObject(outputSchema)) return await failOutputSchema();
  const validated = resultHeld ? { ok: true as const, value: completed.value }
    : result === undefined ? { ok: false as const, reason: 'not_strict_json' as const }
    : validateExecutionRunProfileResult(result, { kind: 'json', schema: outputSchema });
  const capturedExecution = {
    ...(row.execution?.kind === 'action' && (capturedOutput !== undefined || listReading)
      ? { execution: { ...row.execution,
        ...(capturedOutput === undefined ? {} : { output: capturedOutput }),
        ...(listReading ? { listReading } : {}),
      } } : {}),
    ...retainPaidWorkUsage(), ...reportedUsage(),
  };
  const commandOutput = validated.ok && getWorkflowActionOutputKindV1(actionId) === 'command'
    ? WorkflowMachineCommandOutputV1Schema.safeParse(validated.value) : undefined;
  if (commandOutput && !commandOutput.success) {
    // The declared closed command result admitted an unknown-dispatch receipt,
    // not finite output. Retain uncertainty through the existing invocation owner.
    return await fail('action_outcome_unknown', 'outcome_uncertain');
  }
  if (commandOutput?.success) {
    const configuredSuccessExitCodes = (row.execution?.kind === 'action'
      && typeof row.execution.input === 'object'
      && row.execution.input !== null
      && 'successExitCodes' in row.execution.input
      && Array.isArray((row.execution.input as { successExitCodes?: unknown }).successExitCodes))
      ? (row.execution.input as { successExitCodes: readonly number[] }).successExitCodes
      : undefined;
    if (!isAcceptedCommandExitCodeV1(commandOutput.data.exitCode, configuredSuccessExitCodes)) {
      return await fail('command_failed', 'failed', true, commandOutput.data);
    }
  }
  // The Action owner's outcome is data to its other callers; here it settles the step.
  const dispatchedTarget = row.execution?.kind === 'action' ? readTarget(row.execution.input) : undefined;
  const refusal = validated.ok ? readWorkflowActionOutputRefusalV1(
    dispatchedTarget ? formatQualifiedPluginActionId(dispatchedTarget) : actionId, validated.value,
    row.execution?.kind === 'action' ? row.execution.input : undefined, context.definition.purpose) : null;
  if (refusal && validated.ok) {
    if (refusal.lifecycle === 'cancelled') {
      return await cancel(refusal.code, validated.value, refusal.failureCause, refusal.message);
    }
    if (refusal.lifecycle === 'outcome_uncertain') {
      const input = row.execution?.kind === 'action' ? row.execution.input : undefined;
      const result = isWorkflowExecutionRunStartAndWaitV1(actionId, input) ? validated.value : undefined;
      return await fail(refusal.code, refusal.lifecycle, false, result, refusal.failureCause, refusal.message);
    }
    return await fail(refusal.code, 'failed', true, validated.value, refusal.failureCause, refusal.message);
  }
  if (validated.ok && actionId === SESSION_STATUS_GET_ACTION_ID_V1) {
    await settleWorkflowSessionAttentionStatus({ row, result: validated.value, context });
  }
  const settleRetainedObservation = async (): Promise<void> => {
    if (validated.ok || paidSourceUsage.length > 0) await settleRetainedActionObservation(context, row!);
  };
  const actionResult = validated.ok ? validated.value : null;
  let sharedChartNoticeError: string | undefined;
  if (context.deps.tellSharedChartCheckRecipients && alertNotice?.notice && alertNotice.notice.kind !== 'list'
    && !recovery?.partial && !context.signal?.aborted
    && context.automationCause?.kind === 'trigger' && scope.length === 0
    && selectWorkflowMetricCheckNow(context.definition)?.condition === leaf.onlyWhen
    && readWorkflowAlertDelivery(actionResult, row.execution)) {
    try {
      const kind = alertNotice.notice.kind === 'recovery' ? 'recovered' : 'noticed';
      const chart = alertNotice.notice.curve;
      const point = chart?.points[chart.pointIndex];
      const crossing = chart && point ? {
        period: { from: point.periodStart, to: point.periodEnd }, value: point.value,
        limit: kind === 'noticed' ? chart.limit?.value ?? null : null, chart,
      } : undefined;
      await context.deps.tellSharedChartCheckRecipients({
        runId: context.runId, kind, crossing, ...(context.signal ? { signal: context.signal } : {}),
      });
    } catch (error) {
      sharedChartNoticeError = readAxiosResponseErrorCode(error) ?? AUTOMATION_SHARED_CHART_CHECK_NOTICE_FAILED;
    }
  }
  const reviewRequired = classifyWorkflowReviewEntryV1({ mayEnterReview: true, pauseForReview: !recovery && leaf.pauseForReview === true,
    isGeneration: false, inputCompleted: true, observation: { kind: validated.ok ? 'completed' : 'failed' } }) === 'waiting_for_review';
  if (!validated.ok && !reviewRequired) return await failOutputSchema();
  if (reviewRequired) {
    row = await enterReview({ key: row.key, lifecycle: 'waiting_for_review',
      ...capturedExecution,
      ...(reading ? { reading } : {}),
      ...(sharedChartNoticeError ? { reason: sharedChartNoticeError } : {}),
      ...(validated.ok ? { result: actionResult, review: { resultSource: { kind: 'execution_input' as const } } }
        : { reason: 'schema_mismatch', ...('issues' in validated && validated.issues ? { validationIssues: [...validated.issues] } : {}) }),
      resultContract: { kind: 'json', schema: outputSchema } }, context);
    await settleRetainedObservation();
    row = await awaitReviewedInvocation(row, context);
    if (holdReadiness(row) === 'generate') throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
    requireHoldAnswer(row);
    if (row.lifecycle !== 'completed') throw new WorkflowRuntimeInterruption();
  } else {
    if (!validated.ok) return await failOutputSchema();
    const advances = canAdvanceCompletedFrontier(leaf, scope, context, parentKey, memberOrdinal);
    if (recovery) {
      const delivery = readWorkflowAlertDelivery(actionResult, row.execution);
      if (delivery && (!recovery.partial || delivery.receipt.deliveredChannels > 0)) {
        const { receipt, dispatched } = delivery;
        const failedChannels = new Set(receipt.deliveredChannels > 0
          ? receipt.notReached?.map(({ channelId }) => channelId) : undefined);
        const remaining = dispatched?.channelDestinations
          ? dispatched.channelDestinations.filter(choice => failedChannels.has(choice.channelId)
            && !gotWorkflowAlert(receipt.reached ?? [], choice))
          : (dispatched?.channels ?? [...failedChannels]).filter(channelId => failedChannels.has(channelId))
            .map(channelId => ({ channelId }));
        await commitWorkflowAlertRecovery(recovery.observationKey, remaining.length > 0
          ? { ...recovery.state, reachedDestinations: remaining }
          : recovery.state, context);
      }
    }
    // A recovery completes the send without publishing an alarm result to later blocks.
    row = await context.deps.store.commitFact({ key: row.key, lifecycle: 'completed', ...capturedExecution,
      ...(sharedChartNoticeError ? { reason: sharedChartNoticeError } : {}),
      ...(recovery ? {} : { result: actionResult, ...(reading ? { reading } : {}) }),
      ...(advances ? { advanceFrontierTo: Number(memberOrdinal) + 1 } : {}) });
    await settleRetainedObservation();
  }
  if (actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set) {
    context.browserPreparations.record(context.browserPreparationScope, row);
  }
  return row.result ?? actionResult;
}

async function commitWorkflowAlertRecovery(observationKey: string, state: WorkflowRunAlertConditionStateV1, context: ExecutionContext): Promise<void> {
  const root = await context.deps.store.read(workflowInvocationKey({ runId: context.runId, blockId: '$root', scope: [], attempt: 0 }));
  if (!root) throw new WorkflowInputResolutionError('invalid_condition');
  await context.deps.store.commitFact({ key: root.key, lifecycle: root.lifecycle,
    alertConditionStates: { [observationKey]: state } });
}

function readTriggeringAttentionStatusProducer(reference: WorkflowActionFieldBindingV1 | undefined): WorkflowAuthoredProducerRef | undefined {
  return reference?.kind === 'result' && reference.path?.length === 2
    && reference.path[0] === 'triggeringPendingRequest' && reference.path[1] === 'requestId'
    ? reference.producer : undefined;
}

function readTriggeringAttentionResponses(context: ExecutionContext, statusBlockId: string): readonly WorkflowActionLeafV1[] {
  return walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(context.authoredDefinition)).filter(
    (block): block is WorkflowActionLeafV1 => block.kind === 'action' && isSessionAttentionResponseActionId(block.actionId)
      && readTriggeringAttentionStatusProducer(block.input.requestId)?.blockId === statusBlockId,
  );
}

function readTriggeringQuestionApprovalProfileId(
  context: ExecutionContext,
  statusBlockId: string,
  statusProfileId: string | null | undefined,
): string | null | undefined {
  const readProfileId = (approvalProfileId: string | null | undefined) =>
    readWorkflowActionApprovalProfileId({ approvalProfileId, origin: context.origin }) ?? null;
  const answerProfileIds = new Set(readTriggeringAttentionResponses(context, statusBlockId)
    .filter(answer => answer.actionId === SESSION_USER_ACTION_ANSWER_ACTION_ID_V1)
    .map(answer => readProfileId(context.materializedLeaves.find(leaf => leaf.sourceKey === context.sourceKey
      && leaf.blockId === answer.id)?.selection.approvalProfileId)));
  if (answerProfileIds.size === 0) return undefined;
  // One status decision holds for every linked answer, so they must share a profile.
  if (answerProfileIds.size > 1) return null;
  const [answerProfileId] = answerProfileIds;
  return answerProfileId === readProfileId(statusProfileId) ? undefined : answerProfileId;
}

function readWorkflowSessionAttentionSource(
  result: WorkflowJsonValue | undefined,
  cause: NonNullable<ReturnType<typeof readSessionAttentionRunCauseV1>>,
): Readonly<Record<string, WorkflowJsonValue>> | undefined {
  return isWorkflowJsonObject(result) && isWorkflowJsonObject(result.session)
    && result.session.id === cause.evidence.sourceSessionId ? result : undefined;
}

function readWorkflowSessionAttentionUnavailable(status: Readonly<Record<string, WorkflowJsonValue>>): {
  reason: 'stale' | 'source_unavailable';
  summary: string;
} | undefined {
  if (status.triggeringPendingRequest !== undefined) return undefined;
  return Array.isArray(status.pendingRequests)
    ? { reason: 'stale', summary: 'Session attention request already resolved or superseded' }
    : { reason: 'source_unavailable', summary: 'Session pending requests are unavailable' };
}

async function settleWorkflowSessionAttentionStatus(params: Readonly<{
  row: Pick<WorkflowCoordinatorInvocation, 'blockId' | 'execution' | 'key'>;
  result: WorkflowJsonValue;
  context: ExecutionContext;
}>): Promise<void> {
  const { row, result, context } = params;
  const cause = readSessionAttentionRunCauseV1(context.automationCause);
  if (!cause || row.execution?.kind !== 'action') return;
  const status = readWorkflowSessionAttentionSource(result, cause);
  if (!status) return;

  const evaluatesQuestion = row.execution.input.evaluateTriggeringQuestion === true;
  const unavailable = readWorkflowSessionAttentionUnavailable(status);
  let reason: WorkflowSkippedReasonV1;
  let summary: string;
  if (unavailable) {
    // A permission Run only needs the original request when a required input reads it.
    if (cause.evidence.requestKind === 'permission') return;
    ({ reason, summary } = unavailable);
  } else {
    if (evaluatesQuestion) return;
    const decision = ApprovalProfileSessionAttentionDecisionV1Schema.safeParse(status.triggeringQuestionDecision);
    if (!decision.success || decision.data.allowed) return;

    reason = 'no_work';
    summary = decision.data.reason;
  }
  if (!evaluatesQuestion && !readTriggeringAttentionResponses(context, row.blockId).some(
    response => response.actionId === SESSION_USER_ACTION_ANSWER_ACTION_ID_V1,
  )) return;
  await context.deps.store.commitFact({ key: row.key, lifecycle: 'skipped', reason, reasonMessage: summary });
  throw new WorkflowFinishNoWorkTermination(reason, summary);
}

function canAdvanceCompletedFrontier(
  block: WorkflowBlock, scope: WorkflowInvocationPath['scope'], context: ExecutionContext,
  parentKey: string | undefined, memberOrdinal: string,
): boolean {
  // Cleanup still inspects preceding failures, and Discussion results
  // still need their publication before the frontier moves.
  return !context.structuralSequence && !parentKey && scope.length === 0 && block.runWhen !== 'always' && !context.deps.onInvocationSettled
    && Number(memberOrdinal) < context.definition.blocks.length;
}

async function trySettleStaleSessionAttentionFailure(params: Readonly<{
  actionId: string;
  context: ExecutionContext;
  row: Pick<WorkflowCoordinatorInvocation, 'key' | 'execution'>;
  input?: WorkflowJsonValue;
  ensurePersisted?: () => Promise<WorkflowCoordinatorInvocation>;
  errorCode?: string;
  resultValue?: WorkflowJsonValue;
}>): Promise<void> {
  const cause = params.context.automationCause;
  const input = params.input ?? (params.row.execution?.kind === 'action' ? params.row.execution.input : undefined);
  if (
    params.errorCode !== 'permission_request_not_found'
    || !isSessionAttentionResponseActionId(params.actionId)
    || cause?.kind !== 'trigger'
    || cause.triggerKind !== 'sessionLifecycle'
    || cause.evidence.event !== 'userActionRequired'
    || cause.evidence.requestId === undefined
    || input === undefined
    || !answersTriggeringAttentionRequest(cause.evidence, input, {})
  ) {
    return;
  }
  const summary = 'Session attention request already resolved before automation ran';
  await params.ensurePersisted?.();
  await params.context.deps.store.commitFact({
    key: params.row.key,
    lifecycle: 'skipped',
    reason: 'stale',
    reasonMessage: summary,
    ...(params.resultValue !== undefined ? { result: params.resultValue } : {}),
  });
  throw new WorkflowFinishNoWorkTermination('stale', summary);
}

function bindCheckCrossing(
  crossing: WorkflowMetricInvestigationEvidenceV1,
  bindings: WorkflowMetricCrossingInputsV1,
): Record<string, WorkflowJsonValue> {
  return Object.fromEntries(Object.entries(bindings).flatMap<[string, WorkflowJsonValue]>(([name, source]) => {
    if (source !== 'view') return [[name, crossing[source]]];
    return crossing.link ? [[name, { ...crossing.link, ...(crossing.chart ? { chart: crossing.chart } : {}) }]] : [];
  }));
}

async function executeWorkflowBlock(
  leaf: WorkflowNestedLeafV1, scope: WorkflowInvocationPath['scope'], frame: Frame,
  context: ExecutionContext, parentKey?: string, memberOrdinal = '0', crossing?: WorkflowMetricInvestigationEvidenceV1,
): Promise<void> {
  const selected = context.materializedLeaves.find((candidate) => candidate.sourceKey === context.sourceKey
    && candidate.blockId === leaf.id && candidate.kind === 'workflow');
  const authoredChild = selected?.childRef ? context.frozenChildren[selected.childRef] : undefined;
  if (!authoredChild || !selected?.childRef) throw new WorkflowLeafFailure('interrupted', 'content_unavailable');
  const current = await context.deps.store.readCurrent({ runId: context.runId, blockId: leaf.id, scope, memberOrdinal,
    ...(parentKey ? { parentKey } : {}) });
  const captured = current?.container ?? context.seed?.readEnclosing({ blockId: leaf.id, scope });
  let childInputs = captured?.kind === 'body' ? captured.frameInputs : undefined;
  if (childInputs === undefined) {
    const suppliedInputs: Record<string, WorkflowJsonValue> = {};
    const runtime = createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext);
    for (const [name, reference] of Object.entries(leaf.input)) suppliedInputs[name] = await resolveWorkflowValueReference(reference, runtime);
    const cause = context.automationCause;
    if (leaf.metricReaction && cause?.kind === 'trigger') {
      const bindings = leaf.metricReaction.crossingInputs;
      if (crossing && bindings) {
        Object.assign(suppliedInputs, bindCheckCrossing(crossing, bindings));
      } else if (crossing && authoredChild.inputs.some(field => field.name === 'crossing')) {
        suppliedInputs.crossing = crossing;
      }
      try {
        childInputs = resolveWorkflowRunStartInputsV1(authoredChild, suppliedInputs, 'trigger');
      } catch (error) {
        if (error instanceof WorkflowInputErrorV1) throw new WorkflowInputResolutionError('invalid_input');
        throw error;
      }
    } else {
      childInputs = bindAutomationWorkflowInputs({ definition: authoredChild, evidence: suppliedInputs });
    }
  }
  // Each inline admission freezes its inputs before child effects. Reclaim
  // derives the same concrete definition from those persisted inputs.
  const child = freezeWorkflowLoopLimitsV1(authoredChild, childInputs);
  if (!child) throw new WorkflowInputResolutionError('invalid_input');
  const childPurpose = resolveWorkflowCalledPurposeV1(context.definition.purpose, child.purpose);
  const ownBrowser = workflowCallOwnsBrowser(context.definition.purpose, child.purpose);
  const childScope = [...scope, { kind: 'workflow' as const, blockId: leaf.id }];
  await ensureAndCommitContainer(leaf, scope, context, parentKey, memberOrdinal, async (key) => {
    const row = await context.deps.store.read(key);
    if (!row) throw new WorkflowRuntimeInterruption();
    if (row.container?.kind === 'body' && row.container.frameInputs === undefined) {
      await context.deps.store.commitFact({ key, lifecycle: 'running', container: { ...row.container, frameInputs: childInputs } });
    }
    const { workspace } = await resolveLeafWorkspace(leaf, row, scope, frame, context);
    const resolvedRow = await context.deps.store.read(key);
    const frameProjectWorkspace = resolvedRow?.container?.kind === 'body'
      ? resolvedRow.container.frameProjectWorkspace : undefined;
    if (!frameProjectWorkspace?.descriptor) throw new WorkflowRuntimeInterruption();
    // A Workflow is a new lexical and conversation root, not another Run.
    const childFrame: Frame = { scopeRunId: context.runId, structuralKey: key, conversationOwnerKey: row.recordId, resultContext: frame.resultContext,
      blocks: workflowDefinitionInvocationBlocksV1(child), scope: childScope, collectedFailures: false };
    const childContext: ExecutionContext = { ...context, oneAtATime: undefined, definition: childPurpose === child.purpose ? child : { ...child, purpose: childPurpose }, authoredDefinition: child,
      workSuggestionReadActions: readWorkSuggestionActionBindings(child), inputs: childInputs, sourceKey: selected.childRef!, rootOwnerKey: row.recordId,
      suiteBrowserProfileId: context.definition.purpose === 'suite'
        ? context.authoredDefinition.defaults.browserProfileId ?? context.suiteBrowserProfileId
        : context.suiteBrowserProfileId,
      ...(ownBrowser ? { browserRun: createWorkflowBrowserRun(row.recordId, childPurpose === 'test' ? { deps: context.deps, runId: context.runId } : undefined) } : {}),
      ...(context.hasBrowserSet && (ownBrowser || child.purpose === 'suite')
        ? { browserPreparationScope: context.browserPreparations.enter(key, context.browserPreparationScope) } : {}),
      projectWorkspace: { descriptor: workspace,
        ...(frameProjectWorkspace.creationIntent ? { creationIntent: frameProjectWorkspace.creationIntent } : {}) } };
    const nextBlockOrdinal = row.container?.kind === 'body' ? Number(row.container.nextBlockOrdinal) : 0;
    let finalContainer: WorkflowContainerProgressV1 | undefined;
    let browserFailure: Awaited<ReturnType<typeof settlePreparedBrowsers>>;
    let fullyPassed = false;
    let deferFilmSettlement = false;
    const retain = readSuiteTestFilmSink(context, parentKey, leaf.id);
    try {
      try {
        await executeWorkflowBody(childFrame, childContext, async () => {
          for (let index = nextBlockOrdinal; index < child.blocks.length; index++) {
            await executeSequenceBlock(child.blocks, index, childScope, childFrame, childContext, key);
            const container: WorkflowContainerProgressV1 = {
              kind: 'body', nextBlockOrdinal: String(index + 1), frameInputs: childInputs, frameProjectWorkspace,
            };
            if (index + 1 === child.blocks.length) {
              finalContainer = container;
            } else {
              await context.deps.store.commitFact({ key, lifecycle: 'running', container });
            }
          }
        }).then(() => {
          deferFilmSettlement = ownBrowser && nextBlockOrdinal === 0 && !retain && !context.seed && !child.finalOutput
            && (!current || current.lifecycle === 'pending' || current.lifecycle === 'waiting_for_capacity')
            && canDeferTestFilmSettlement(childContext.browserRun, childContext.deps);
        }).finally(async () => {
          if (ownBrowser && !deferFilmSettlement) browserFailure = await settlePreparedBrowsers(childContext.browserRun);
        });
      } catch (error) {
        if (childPurpose && !childContext.signal?.aborted) {
          const thrown = workflowHandlerFailure(error);
          if (thrown || error instanceof WorkflowFinishNoWorkTermination) {
            const failure = await readWorkflowPurposeFailure(childContext, childFrame, { browserFailure, thrownCode: thrown?.code });
            if (failure) throw new WorkflowLeafFailure('failed', failure.reason, true, undefined, failure.reasonMessage);
          }
        }
        throw error;
      }
      if (childPurpose && (browserFailure || childFrame.collectedFailures || nextBlockOrdinal > 0 || (ownBrowser && context.hasBrowserSet))) {
        const failure = await readWorkflowPurposeFailure(childContext, childFrame, { browserFailure });
        if (failure) throw new WorkflowLeafFailure('failed', failure.reason, true, undefined, failure.reasonMessage);
      }
      if (childPurpose) {
        const reason = await readWorkflowPurposeNoWork(childContext, childFrame);
        if (reason) throw new WorkflowFinishNoWorkTermination(reason);
      }
      if (childFrame.collectedFailures) frame.collectedFailures = true;
      const returned = child.finalOutput && (context.seed?.kind !== 'test_step' || context.seed.classify({ blockId: leaf.id, scope }) !== 'enclosing')
        ? await resolveWorkflowValueReference(child.finalOutput, createResolutionRuntime(childInputs, childFrame, context.deps.store, context.deps.sessionContext))
        : undefined;
      fullyPassed = !childFrame.collectedFailures;
      return leaf.metricReaction?.crossingInputs !== undefined && returned !== undefined
        ? { ...(finalContainer ? { container: finalContainer } : {}), result: returned }
        : finalContainer;
    } finally {
      if (deferFilmSettlement) await settlePreparedBrowsers(childContext.browserRun, fullyPassed && !childContext.signal?.aborted);
      if (ownBrowser && childContext.browserRun.automatic.film) {
        const { capture, failedAtMs } = childContext.browserRun.film;
        const occurrence = { invocationId: row.recordId, fullyPassed, capture, failedAtMs };
        if (retain) retain(occurrence);
        else publishTestFilm(context.deps, occurrence);
      }
    }
  }, current?.container?.kind === 'body'
    ? { ...current.container, frameInputs: childInputs }
    : { kind: 'body', nextBlockOrdinal: '0', frameInputs: childInputs }, context.definition.purpose !== undefined);
}

async function executeStepBlock(
  step: WorkflowStep,
  scope: WorkflowInvocationPath['scope'],
  frame: Frame,
  context: ExecutionContext,
  parentKey?: string,
  memberOrdinal = '0',
  supplementalInputValues: readonly WorkflowJsonValue[] = [],
  metricReactionCrossing?: WorkflowMetricInvestigationEvidenceV1,
): Promise<WorkflowJsonValue> {
  const unavailablePoolMachines = new Set<string>();
  for (;;) {
    try {
      return await executeStepBlockOnTarget(step, scope, frame, context, parentKey, memberOrdinal,
        supplementalInputValues, metricReactionCrossing, unavailablePoolMachines);
    } catch (error) {
      if (!(error instanceof WorkflowSessionTargetUnavailable)) throw error;
      assertWorkflowAbortSignal(context);
      unavailablePoolMachines.add(error.machineId);
    }
  }
}

async function executeStepBlockOnTarget(
  step: WorkflowStep,
  scope: WorkflowInvocationPath['scope'],
  frame: Frame,
  context: ExecutionContext,
  parentKey: string | undefined,
  memberOrdinal: string,
  supplementalInputValues: readonly WorkflowJsonValue[],
  metricReactionCrossing: WorkflowMetricInvestigationEvidenceV1 | undefined,
  unavailablePoolMachines: Set<string>,
): Promise<WorkflowJsonValue> {
  // The step's visible number in this frame's definition (a nested workflow numbers its own), the one
  // the editor heading and the Run map show; titles read it, never the persisted sibling slot.
  const stepOrdinal = workflowBlockOrdinalV1(workflowDefinitionInvocationBlocksV1(context.definition), step.id);
  const reaction = step.metricReaction;
  const notice = metricReactionCrossing && reaction && 'notifyBlockId' in reaction
    ? frame.blocks.find(block => block.id === reaction.notifyBlockId) : undefined;
  const metricReactionReading = notice?.kind === 'action' && notice.onlyWhen && isWorkflowSeriesCondition(notice.onlyWhen)
    ? workflowMetricReadingReference(notice.onlyWhen) : undefined;
  const current = await context.deps.store.readCurrent({ runId: context.runId, blockId: step.id, scope, memberOrdinal, ...(parentKey ? { parentKey } : {}) });
  const candidateKey = workflowInvocationKey({ runId: context.runId, blockId: step.id, scope, attempt: 0 });
  const existing = current;
  const key = existing?.key ?? candidateKey;
  if (existing?.lifecycle === 'waiting_for_review') {
    const resolved = await awaitReviewedInvocation(existing, context);
    if (holdReadiness(resolved) === 'generate') {
      assertWorkflowAbortSignal(context);
      if (!resolved.review?.decision) throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
      const originalMaterialized = resolved.input ? undefined : await materializeWorkflowStepInput({ document: step.document,
        automationCause: context.automationCause, metricReactionCrossing, metricReactionReading,
        ...(context.sourceKey === '$root' ? { homeViewCheck: context.deps.homeViewCheck } : {}),
        references: [...step.input, ...supplementalInputValues.map((value) => ({ kind: 'literal' as const, value }))],
        runtime: createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext,
          undefined, context.deps.serverId) });
      const original: WorkflowAuthoredInputV1 = {
        document: originalMaterialized?.metricReadingDocument ?? (step.metricReaction ? resolved.input?.document : undefined)
          ?? step.document,
        input: resolved.input ? [...resolved.input.input] : [...originalMaterialized!.values],
      };
      const input: WorkflowAuthoredInputV1 = { ...original, document: { ...original.document,
        text: `${original.document.text}\n\nGenerate the required result for this step and return it as the exact terminal output. Do not publish a draft during this input. The workflow will continue automatically when the result is valid.` } };
      await context.deps.store.admitReplacement({ kind: 'review', prior: resolved, input,
        recordId: deriveWorkflowReplacementId(['workflow.review.generate', context.runId, resolved.recordId,
          resolved.review.decision.requestedFromContentRevision]) });
    }
    return await executeStepBlock(step, scope, frame, context, parentKey, memberOrdinal, supplementalInputValues, metricReactionCrossing);
  }
  if (step.pauseForReview && existing?.lifecycle === 'completed') {
    // A result the person asked to generate completes its replacement attempt without a second review.
    const requested = existing.review?.resultSource?.kind === 'execution_input' && existing.previousAttemptRecordId
      ? await context.deps.store.readByLogicalInvocation(existing.previousAttemptRecordId) : undefined;
    if (requested?.review?.decision?.kind !== 'generate') requireHoldAnswer(existing);
  }
  const valueRuntime = createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext);
  const binding = context.seed ? createWorkflowProducerBinding({ runId: context.runId, store: context.deps.store, frame,
    resolveIndex: reference => resolveWorkflowValueReference(reference, valueRuntime) }) : valueRuntime.producerBinding;
  const { leaf: selectedLeaf, producerBinding } = await resolveInvocationLeaf({ ...context, itemValue: frame.item?.value },
    step, frame, binding, existing?.execution);
  if (selectedLeaf.unavailableEngine) throw new WorkflowLeafFailure('failed', selectedLeaf.unavailableEngine.reason);
  const { selection: selectedExecution, executionTarget } = selectedLeaf;
  const conversationBinding = selectedLeaf.participant?.kind === 'session'
    ? { kind: 'existing_session' as const, sessionId: selectedLeaf.participant.session.sessionId,
      machineId: selectedLeaf.participant.machineId }
    : selectedLeaf.participant?.kind === 'model' ? { kind: 'fresh' as const }
    : resolveWorkflowConversationBinding({
    execution: selectedExecution,
    authoredConversation: selectedLeaf.authoredStep.execution?.conversation,
    inheritedOwnerKey: frame.conversationOwnerKey,
    rootOwnerKey: context.rootOwnerKey,
    targetClass: executionTarget.kind,
    frame,
    });
  const failedReviewerReceipt = existing && isRetainedWorkflowSessionReviewFailure(existing);
  if (existing && (existing.lifecycle === 'completed' || failedReviewerReceipt)) {
    if (existing.execution && conversationBinding.kind === 'shared' && !failedReviewerReceipt) {
      // Replaying a terminal predecessor releases no input. Its serialized,
      // sequence-aware pointer repair must not wait behind a recovered child
      // that cannot be reached until this predecessor has been replayed.
      const previous = existing.recovery?.conversation === 'fresh_agent' && existing.previousAttemptRecordId
        ? await context.deps.store.readByLogicalInvocation(existing.previousAttemptRecordId) : undefined;
      await context.deps.store.commitSharedConversation({
        scopeOwnerKey: conversationBinding.scopeOwnerKey, targetClass: conversationBinding.targetClass,
        invocationRecordId: existing.recordId,
        ...(previous?.execution ? { replacesExecution: previous.execution } : {}),
      });
    }
    const result = existing.result ?? null;
    return result;
  }
  if (existing) {
    const failure = conversationBinding.kind === 'origin_session' && existing.lifecycle === 'cancel_requested'
      ? undefined : persistedFailure(existing, context.automationCause);
    if (failure) throw failure;
    if (existing.lifecycle === 'superseded') {
      throw new WorkflowLeafFailure('interrupted', existing.reason ?? 'retry_not_current');
    }
  }
  const path = { blockId: step.id, scope };
  if (context.seed && conversationBinding.kind === 'from_step') {
    const seeded = await valueRuntime.producerBinding.resolve(conversationBinding.producer);
    if (seeded && context.seed.isSeeded(seeded.recordId)) throw new WorkflowExecutionSeedError('workflow_seed_custody_unavailable');
  }
  const heldBeforeOriginInput = conversationBinding.kind === 'origin_session' && existing?.lifecycle === 'needs_attention'
    && existing.reason === 'held_by_person' && !existing.execution;
  const restartBeforeSpawn = existing?.reason === WORKFLOW_STEP_STOPPED_WITH_DAEMON
    && (!existing.execution
      || existing.execution.kind === 'action' && existing.execution.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1);
  const isOriginInput = conversationBinding.kind === 'origin_session';
  // This fresh Session has a place, but neither a startup operation nor an
  // input release was recorded. Continue preparation with its original identity.
  const reservedBeforeSessionStartup = executionTarget.kind === 'session' && !isOriginInput
    && existing?.lifecycle === 'admitting' && !existing.execution && existing.input?.renderedText === undefined
    && (conversationBinding.kind === 'fresh' || conversationBinding.kind === 'shared'
      || existing.recovery?.conversation === 'fresh_agent');
  const rejoining = existing !== undefined
    && !reservedBeforeSessionStartup
    && existing.lifecycle !== 'pending'
    && existing.lifecycle !== 'waiting_for_capacity'
    && !heldBeforeOriginInput
    && !restartBeforeSpawn;
  const existingSessionId = conversationBinding.kind === 'existing_session' ? conversationBinding.sessionId
    : conversationBinding.kind === 'origin_session' ? context.originSessionId : undefined;
  const preparation = existingSessionId ? selectBrowserPreparation(context.browserPreparationScope, existingSessionId) : undefined;
  if (!rejoining && existingSessionId && !await prepareWorkflowBrowser(context, frame, existingSessionId, preparation)) {
    assertWorkflowAbortSignal(context);
    throw await recordFailedLeaf(step, scope, context, parentKey, memberOrdinal,
      { reason: BROWSER_REQUEST_RULES_UNSUPPORTED }, undefined, frame);
  }
  const intent = existing ?? {
    key, recordId: context.deps.allocateInvocationRecordId(), acceptedAtMs: Date.now(), runId: context.runId, blockId: step.id, memberOrdinal, ...(parentKey ? { parentKey } : {}),
    path, blockKind: 'step' as const, attempt: 0, lifecycle: 'pending' as const, resultContract: step.result,
  };
  const persistIntent = async (input?: WorkflowAuthoredInputV1) => {
    assertWorkflowAbortSignal(context);
    const definitionRevision = readPinnedWorkflowStepRevision(existing) === undefined ? context.selectedDefinitionRevision : undefined;
    try {
      return await context.deps.store.ensureIntent({ ...intent, blockKind: 'step', ...(input ? { input } : {}),
        ...(definitionRevision === undefined ? {} : { definitionRevision, ...(context.structuralSequence && {
            expectedDefinitionRevision: context.structuralSequence.expectedDefinitionRevision,
          }) }) });
    } catch (error) {
      if (error instanceof WorkflowStepRevisionChanged) throw error;
      // Allocation retains the exact parent CAS, including a Pause/Cancel
      // that arrived while the input was being resolved.
      await reconcileAdmissionRefusal(context);
      throw error;
    }
  };
  let admitted: WorkflowCoordinatorInvocation;
  if (rejoining) {
    // `admitting` may represent a lost admission acknowledgement. Without
    // correspondence the executor may only observe the deterministic identity,
    // never release input because a live controller cannot be found.
    if (!existing?.execution && existing?.lifecycle !== 'admitting') {
      throw new WorkflowLeafFailure('interrupted', 'continuation_unavailable');
    }
    admitted = existing;
  } else {
    // Allocation is fenced separately from input release. Preparation stays
    // pending; the adapter's final callback validates the exact parent claim
    // and controls atomically with the admitting fact after all async work.
    admitted = intent;
  }
  const previousAttempt = admitted.previousAttemptRecordId
    ? await context.deps.store.readByLogicalInvocation(admitted.previousAttemptRecordId)
    : undefined;
  const isReviewGeneration = previousAttempt?.review?.decision?.kind === 'generate';
  const recoveryPrevious = admitted.recovery?.conversation === 'same_conversation'
    ? await readRetainedConversationAttempt(admitted, context.deps.store) : previousAttempt;
  const recoveryInput = admitted.recovery?.input;
  const effectiveStep = recoveryInput?.kind === 'replacement'
    ? { ...step, document: recoveryInput.value.document }
    : step;
  // Conversation custody may point to another invocation; original input
  // belongs to this leaf's exact previous attempt, regardless of that choice.
  const persistedInput = admitted.input
    ?? (recoveryInput?.kind === 'original' ? previousAttempt?.input : undefined);
  let document = persistedInput?.document ?? effectiveStep.document;
  let replyParent = admitted.discussionReplyTo;
  let input: MaterializedWorkflowStepInput;
  try {
    if (!replyParent && step.discussionReplyTo && context.deps.resolveDiscussionReplyParent) {
      const producer = await producerBinding.resolve(step.discussionReplyTo);
      if (!producer || producer.lifecycle !== 'completed') throw new WorkflowInputResolutionError('missing_reference');
      replyParent = await context.deps.resolveDiscussionReplyParent({ runId: context.runId, invocation: producer });
    }
    if (!persistedInput && recoveryInput?.kind !== 'replacement' && step.promptArtifactId) {
      const markdown = await context.deps.readSavedPrompt?.(step.promptArtifactId, context.signal);
      if (markdown === undefined) throw new WorkflowInputResolutionError('missing_reference');
      document = { ...document, text: markdown, references: [] };
    }
    const inputRuntime = createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext,
      undefined, context.deps.serverId, context.automationCause);
    const materialized: Awaited<ReturnType<typeof materializeWorkflowStepInput>> = step.inputMode === 'none'
      ? { text: '', references: [], attachments: [], values: [] } : await materializeWorkflowStepInput({
      automationCause: context.automationCause,
      ...(context.sourceKey === '$root' ? { homeViewCheck: context.deps.homeViewCheck } : {}),
      ...(persistedInput || recoveryInput?.kind === 'replacement' ? {} : { metricReactionCrossing, metricReactionReading }),
      document,
      ...(persistedInput ? { retainedInput: persistedInput } : {}),
      imageReferences: step.imageInputs,
      compactForRunStart: executionTarget.kind === 'detached_run',
      references: persistedInput
        ? persistedInput.input.map((value) => ({ kind: 'literal' as const, value }))
        : recoveryInput?.kind === 'replacement'
          ? recoveryInput.value.input.map((value) => ({ kind: 'literal' as const, value }))
          : [
              ...step.input,
              ...supplementalInputValues.map((value) => ({ kind: 'literal' as const, value })),
            ],
      // Accepted input already contains the captured Discussion frontier. A
      // reconstructed literal is not an invitation to append today's history.
      runtime: persistedInput ? { ...inputRuntime, resolveDiscussionContext: undefined } : inputRuntime,
      ...((step.pauseForReview || step.showProvisionalResult) && !isReviewGeneration ? { reviewContext: {
        runId: context.runId, invocationRecordId: admitted.recordId,
        ...(step.showProvisionalResult ? { publicationOnly: true as const } : {}),
      } } : {}),
    });
    const { metricReadingDocument, ...stepInput } = materialized;
    input = stepInput;
    document = metricReadingDocument ?? document;
    // Review verification renders against the comparison its Start opens in the resolved workspace.
    if (!rejoining && !step.reviewVerification && step.inputMode !== 'none'
      && executionTarget.kind === 'detached_run' && input.renderedText === undefined) {
      const conversation = resolveWorkflowConversationSelection({
        invocation: admitted,
        ...(recoveryPrevious?.execution ? { recoveryPreviousExecution: recoveryPrevious.execution } : {}),
        execution: selectedExecution, conversationBinding, runId: context.runId, executionTarget,
      });
      if (conversation.kind === 'select' && conversation.binding.kind === 'fresh') {
        // A fresh Run's Start text is already determined. Keep it with the same
        // pending intent as the captured values across preparation interruption.
        const renderedText = renderWorkflowRunStartInstructions(
          input, renderWorkflowRoleInstructions(selectedLeaf.role, context.authorization),
        );
        if (renderedText !== null) input = { ...input, renderedText };
      }
    }
  } catch (error) {
    // No executor or workspace preparation has run at this point.
    if (!rejoining) {
      admitted = await persistIntent();
      if (error instanceof WorkflowInputResolutionError && error.code === 'workflow_input_too_large') {
        const splitInput = await readFailedSplitReviewInput(step, frame, context);
        const failed = await context.deps.store.commitFact({ key: admitted.key, lifecycle: 'failed', reason: error.code,
          ...(splitInput ? { input: splitInput } : {}) });
        throw persistedFailure(failed, context.automationCause)!;
      }
    }
    throw error;
  }
  // A retry or reconnect keeps the original invocation's purpose, including its absence.
  const priorInput = admitted.input ?? previousAttempt?.input;
  const turnPurpose = priorInput ? priorInput.turnPurpose
    : isOriginInput && context.sourceKey === '$root' && context.origin?.reviewCorrectionStepIds?.includes(step.id)
      ? 'improve_fix' : undefined;
  const authoredInput: WorkflowAuthoredInputV1 = {
    document,
    ...(turnPurpose === undefined ? {} : { turnPurpose }),
    input: [...input.values],
    ...(input.imageInputs === undefined ? {} : { imageInputs: [...input.imageInputs] }),
    ...(input.renderedText === undefined ? {} : { renderedText: input.renderedText }),
  };
  // The input is already known before preparation. Seal it in the existing
  // admission write instead of a second fact and root-projection round trip.
  if (!rejoining) admitted = await persistIntent(step.inputMode === 'none' ? undefined : authoredInput);
  const invocation: WorkflowProgressEnvelopeV1 = {
    kind: 'happier.workflow-progress.v1',
    invocationPath: path,
    blockKind: 'step',
    attempt: String(admitted.attempt),
    logicalInvocationRecordId: admitted.logicalInvocationRecordId ?? admitted.recordId,
    resultContract: step.result,
    ...(admitted.execution && !restartBeforeSpawn && !(isOriginInput && !rejoining) ? { execution: admitted.execution } : {}),
    ...(admitted.recovery ? { recovery: admitted.recovery } : {}),
    ...(admitted.reason === WORKFLOW_STEP_STOPPED_WITH_DAEMON ? { reason: { code: WORKFLOW_STEP_STOPPED_WITH_DAEMON } } : {}),
    ...(admitted.workspace ? { workspace: admitted.workspace } : {}),
    ...(admitted.poolCapacityWait ? { poolCapacityWait: admitted.poolCapacityWait } : {}),
    ...(admitted.previousAttemptRecordId ? { previousAttemptRecordId: admitted.previousAttemptRecordId } : {}),
    ...(admitted.observationDeadline ? { observationDeadline: admitted.observationDeadline } : {}),
  };
  const executionInput: MaterializedWorkflowStepInput = { ...input,
    ...(replyParent ? { discussionReplyTo: replyParent } : {}) };
  let durableExecution = restartBeforeSpawn ? undefined : admitted.execution;
  let waitingAfterStartupRefusal = false;
  const onPoolCapacityWait: NonNullable<Parameters<WorkflowStepExecutor>[0]['onPoolCapacityWait']> = async (poolCapacityWait, observe) => {
    // The receiver refused before creating a Session. Stop can settle the leaf
    // while it waits for room. Once another dispatch is possible, observe it as usual.
    waitingAfterStartupRefusal = observe !== undefined;
    assertWorkflowAbortSignal(context);
    const current = observe ? await context.deps.store.read(key) : admitted;
    if (current?.lifecycle !== 'waiting_for_capacity' || !sameStrictJsonValue(current.poolCapacityWait, poolCapacityWait)) {
      admitted = await context.deps.store.commitFact({ key, lifecycle: 'waiting_for_capacity', poolCapacityWait });
    }
    assertWorkflowAbortSignal(context);
    await observe?.();
    waitingAfterStartupRefusal = false;
  };
  const inputAskRequestId = deriveWorkflowSessionInputAskRequestIdV1({ purpose: 'invocation', runId: context.runId, invocationRecordId: admitted.recordId });
  const isInputAsk = (execution: NonNullable<WorkflowProgressEnvelopeV1['execution']>) => execution.kind === 'action'
    && execution.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && execution.actionRequestId === inputAskRequestId;
  const onOriginInputOffered: Parameters<WorkflowStepExecutor>[0]['onOriginInputOffered'] = isOriginInput ? async (correspondence, renderedText) => {
      if (correspondence.sessionId !== context.originSessionId
        || (durableExecution && !isInputAsk(durableExecution) && !sameStrictJsonValue(durableExecution, correspondence))) {
        throw new Error('workflow_invocation_fact_conflict');
      }
      assertWorkflowAbortSignal(context);
      try {
        admitted = await context.deps.store.commitFact({ key, lifecycle: 'admitting', execution: correspondence,
          input: { ...authoredInput, renderedText,
            ...(selectedExecution.workStartPreferencesV1 ? { workStartPreferencesV1: selectedExecution.workStartPreferencesV1 } : {}) },
          resultContract: step.result,
          ...(replyParent ? { discussionReplyTo: replyParent } : {}) });
        durableExecution = correspondence;
      } catch (error) {
        await reconcileAdmissionRefusal(context);
        throw error;
      }
    } : undefined;
  const restoreResultContract = admitted.lifecycle === 'waiting_for_capacity' && admitted.resultContract === undefined;
  if (restoreResultContract || (step.inputMode !== 'none' && !admitted.input) || (replyParent && !admitted.discussionReplyTo)) {
    admitted = await context.deps.store.commitFact({
      key,
      lifecycle: admitted.lifecycle,
      ...(restoreResultContract ? { resultContract: step.result } : {}),
      ...(step.inputMode !== 'none' && !admitted.input ? { input: authoredInput } : {}),
      ...(replyParent ? { discussionReplyTo: replyParent } : {}),
    });
  }
  const admissionKey = await resolveConversationAdmissionKey({ conversationBinding, producerBinding, admitted, context,
    run: frame.resultContext });
  const releaseAdmission = admissionKey === undefined
    ? (_failure?: { error: unknown }) => undefined : await context.admissionGate.acquire(admissionKey, admitted.recordId);
  let nativeTerminalCommitted = false;
  let awaitsTurn = false;
  let admissionFailure: { error: unknown } | undefined;
  try {
    if (admitted.execution && admitted.execution.kind !== 'action' && conversationBinding.kind === 'shared') {
      await context.deps.store.commitSharedConversation({
        scopeOwnerKey: conversationBinding.scopeOwnerKey,
        targetClass: conversationBinding.targetClass,
        invocationRecordId: admitted.recordId,
        ...(admitted.recovery?.conversation === 'fresh_agent' && recoveryPrevious?.execution
          ? { replacesExecution: recoveryPrevious.execution } : {}),
      });
    }
    const workspaceSelection = selectedLeaf.authoredStep.execution?.workspace;
    let taskStart: InternalTaskStartAdmissionV1 | undefined;
    if (workspaceSelection?.kind === 'new_worktree' && workspaceSelection.taskStart
      && !admitted.workspace?.creationIntent && !admitted.workspace?.descriptor) {
      taskStart = await resolveWorkflowTaskStart(valueRuntime.producerBinding, workspaceSelection.taskStart, frame, context);
      if (!taskStart) await requireWorkflowWorkspace({ ok: false, code: 'source_workspace_unavailable' }, admitted, context);
    }
    let preparedStep: Awaited<ReturnType<WorkflowStepPreparer>> | undefined;
    if (!admitted.execution || (isOriginInput && !rejoining)) {
      if (!rejoining) await context.deps.waitForNewWorkAdmission?.(context.signal);
      if (!rejoining) assertWorkflowAbortSignal(context);
      preparedStep = await context.deps.prepareStep?.({
        runId: context.runId,
        source: context.source,
        step: effectiveStep,
        ...(selectedLeaf.role ? { role: selectedLeaf.role } : {}),
        ...(selectedLeaf.admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1: selectedLeaf.admittedPresetSecretBindingsV1 } : {}),
        ...(selectedLeaf.initialTriggers?.length ? { initialTriggers: selectedLeaf.initialTriggers } : {}),
        ...(stepOrdinal === null ? {} : { stepOrdinal }),
        invocation,
        invocationRecordId: admitted.recordId,
        producerBinding,
        conversationBinding,
        ...(context.automationCause ? { automationCause: context.automationCause } : {}),
        ...(context.originSessionId ? { originSessionId: context.originSessionId } : {}),
        ...(context.origin ? { origin: context.origin } : {}),
        onPoolCapacityWait,
        unavailablePoolMachines,
        ...(onOriginInputOffered ? { onOriginInputOffered } : {}),
        ...(recoveryPrevious?.execution ? { recoveryPreviousExecution: recoveryPrevious.execution } : {}),
        ...(recoveryPrevious?.workspace?.descriptor
          ? { recoveryPreviousWorkspace: recoveryPrevious.workspace.descriptor }
          : {}),
        execution: selectedExecution,
        ...(selectedLeaf.participant ? { participant: selectedLeaf.participant } : {}),
        executionTarget,
        authorization: context.authorization,
        ...(frame.item ? { item: frame.item } : {}),
        ...(frame.iteration ? { iteration: frame.iteration } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
      }).catch(async (error: unknown) => {
        assertWorkflowAbortSignal(context);
        if (error instanceof WorkflowSessionTargetUnavailable
          || error instanceof WorkflowControlBoundary || error instanceof WorkflowRuntimeInterruption
          || error instanceof WorkflowStepRevisionChanged
          || classifyServerEndpointError(error, { allowMessageHeuristics: false }).retryable
          || parseActionExecuteFailure(error)) throw error;
        // Preparation precedes native dispatch. An unexpected local failure has
        // no effect to reconcile, and rejoining the same accepted input repeats it.
        const failed = await context.deps.store.commitFact({
          key,
          lifecycle: 'failed',
          reason: WORKFLOW_STEP_PREPARATION_FAILED,
          failureCause: projectActionFailureCauseV1(error, 'workflow.step.prepare'),
        });
        nativeTerminalCommitted = true;
        throw persistedFailure(failed, context.automationCause)!;
      });
      if (!rejoining) assertWorkflowAbortSignal(context);
      if (preparedStep?.failure) {
        if (classifyWorkflowReviewEntryV1({ mayEnterReview: !rejoining && !durableExecution,
          pauseForReview: step.pauseForReview === true, isGeneration: isReviewGeneration, inputCompleted: false,
          observation: preparedStep.failure, continuationRefusedBeforeAdmission: true }) === 'waiting_for_review') {
          const row = await enterReview({ key, lifecycle: 'waiting_for_review', reason: preparedStep.failure.code,
            ...(preparedStep.failure.reasonDetails ? { reasonDetails: preparedStep.failure.reasonDetails } : {}) }, context, () => {
            nativeTerminalCommitted = true;
            releaseAdmission();
          });
          await awaitReviewedInvocation(row, context);
          return await executeStepBlock(step, scope, frame, context, parentKey, memberOrdinal, supplementalInputValues, metricReactionCrossing);
        }
        if (preparedStep.failure.kind === 'failed' && isSplitWorkflowSessionReviewStep(executionInput)) {
          const receipt = projectWorkflowSessionReviewResult({ input: executionInput }, preparedStep.failure);
          if (receipt.kind === 'completed') {
            const result = storeWorkflowStepResult(step, validateStepResult(step, receipt.result, 'typed'));
            await context.deps.store.commitFact({ key, lifecycle: 'failed', reason: preparedStep.failure.code, result,
              ...(preparedStep.failure.reasonDetails ? { reasonDetails: preparedStep.failure.reasonDetails } : {}) });
            nativeTerminalCommitted = true;
            return result;
          }
        }
        const failed = await context.deps.store.commitFact({
          key,
          lifecycle: preparedStep.failure.kind,
          reason: preparedStep.failure.code,
          ...(preparedStep.failure.reasonDetails ? { reasonDetails: preparedStep.failure.reasonDetails } : {}),
        });
        nativeTerminalCommitted = preparedStep.failure.kind === 'failed';
        throw new WorkflowLeafFailure(
          persistedFailure(failed, context.automationCause)?.state ?? 'interrupted',
          preparedStep.failure.code,
          preparedStep.failure.kind === 'failed',
        );
      }
    }
    const boundedSessionStep = executionTarget.kind === 'session' && !isOriginInput && context.deps.store.hasAgentStepWorkCapacity;
    let workspaceForAdmission: WorkflowWorkspaceProgressV1 | undefined;
    const beforeInputAdmission = async (renderedText?: string) => {
      await context.deps.waitForNewWorkAdmission?.(context.signal);
      assertWorkflowAbortSignal(context);
      if (!isOriginInput && (admitted.lifecycle === 'pending'
        || admitted.lifecycle === 'waiting_for_capacity' && (boundedSessionStep || !admitted.workspace?.poolWorkerStart)
        || admitted.lifecycle === 'admitting'
        || boundedSessionStep && renderedText !== undefined && durableExecution?.kind === 'action'
          && durableExecution.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
        || (admitted.lifecycle === 'waiting_for_approval' && admitted.execution?.kind === 'action'
          && (admitted.execution.actionId === 'discussion.invite' || isInputAsk(admitted.execution))))) {
        try {
          const fact = { key, lifecycle: 'admitting' as const,
            ...(workspaceForAdmission ? { workspace: workspaceForAdmission } : {}),
            ...(renderedText !== undefined && admitted.input?.renderedText === undefined
              ? { input: { ...authoredInput, renderedText } } : {}),
          };
          admitted = context.deps.store.admitAgentStep
            ? await context.deps.store.admitAgentStep(fact, context.signal)
            : await context.deps.store.commitFact(fact);
        } catch (error) {
          // A lost transition response is ambiguous. Do not dispatch on the
          // strength of a subsequent read that merely says `admitting`.
          try {
            await reconcileAdmissionRefusal(context);
          } catch (boundary) {
            // The Session was being brought back when the Pause came. No input left yet, so
            // Resume starts this step instead of looking for an input nobody sent.
            if (boundary instanceof WorkflowControlBoundary && boundary.state === 'paused'
              && admitted.lifecycle === 'admitting' && !durableExecution) {
              admitted = await context.deps.store.commitFact({ key, lifecycle: 'pending' });
            }
            throw boundary;
          }
          throw error;
        }
      }
      await context.deps.waitForNewWorkAdmission?.(context.signal);
      assertWorkflowAbortSignal(context);
    };
    // A fresh Session can start before its first input. Record admission
    // before startup, including prompt steps without a Run work-place limit.
    if (preparedStep?.freshSession && !rejoining && (boundedSessionStep || step.inputMode !== 'none')) {
      await beforeInputAdmission();
    }
    const defaultWorkspaceOwner = await context.deps.store.readByLogicalInvocation(context.rootOwnerKey);
    const sessionCreationKey = admitted.workspace?.sessionCreationKey ?? (preparedStep?.freshSessionWorkspace
      ? readWorkflowStepSessionCreationKey(context.runId, admitted.recordId) : undefined);
    const canPublishWorkspaceWithAdmission = !rejoining && !isOriginInput && !preparedStep?.freshSessionWorkspace && !admitted.workspace?.descriptor
      && selectedLeaf.participant?.kind !== 'model'
      && (admitted.lifecycle === 'pending' || admitted.lifecycle === 'waiting_for_capacity' || admitted.lifecycle === 'admitting');
    const workspaceResolution = await context.deps.resolveWorkspace({
      runId: context.runId,
      definition: selectedLeaf.authoredDefinition,
      step: selectedLeaf.authoredStep,
      invocation: admitted,
      scope,
      producerBinding,
      resolveBaseRevision: reference => resolveWorkflowValueReference(reference,
        createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext)),
      ...(taskStart ? { taskStart } : {}),
      conversationBinding,
      ...(canPublishWorkspaceWithAdmission ? { publishProjectWorkspaceWithAdmission: true } : {}),
      ...(context.projectWorkspace ? { projectWorkspace: context.projectWorkspace } : {}),
      ...(defaultWorkspaceOwner ? { defaultWorkspaceOwner } : {}),
      ...((selectedLeaf.participant?.kind === 'model'
        || conversationBinding.kind === 'from_step' || conversationBinding.kind === 'existing_session' || conversationBinding.kind === 'origin_session'
        || conversationBinding.kind === 'shared')
        && executionTarget.kind === 'session' && (!selectedExecution.workspace || selectedExecution.workspace.kind === 'inherit')
        ? { useConversationWorkspace: true } : {}),
      ...(preparedStep?.conversationWorkspace
        ? { conversationWorkspace: preparedStep.conversationWorkspace }
        : {}),
      ...(preparedStep?.freshSessionWorkspace ? { freshSessionWorkspace: preparedStep.freshSessionWorkspace } : {}),
      ...(preparedStep?.poolWorkerStart ? { poolWorkerStart: preparedStep.poolWorkerStart } : {}),
      ...(sessionCreationKey ? { sessionCreationKey } : {}),
    });
    if (!rejoining) assertWorkflowAbortSignal(context);
    const resolvedWorkspace = await requireWorkflowWorkspace(workspaceResolution, admitted, context);
    const stepWorkspace: WorkflowWorkspaceProgressV1 = { ...invocation.workspace, descriptor: resolvedWorkspace,
      ...(preparedStep?.poolWorkerStart ? { poolWorkerStart: preparedStep.poolWorkerStart } : {}),
      ...(sessionCreationKey ? { sessionCreationKey } : {}) };
    workspaceForAdmission = workspaceResolution.publishWithAdmission ? stepWorkspace : undefined;
    let execution: WorkflowStepExecutionResult;
    if (!admitted.execution && !rejoining) {
      assertWorkflowAbortSignal(context);
      await context.deps.waitForNewWorkAdmission?.(context.signal);
    }
    const review = step.reviewVerification && !admitted.execution && !rejoining
      ? readWorkflowSessionReviewStep(executionInput) : null;
    const reviewVerification = !admitted.execution && !rejoining
      ? await resolveWorkflowReviewVerification(step, createResolutionRuntime(context.inputs, frame, context.deps.store, context.deps.sessionContext),
        review, context.origin?.reviewRoundAdmitted)
      : undefined;
    // A refused, steered or interrupted input can settle without a provable new turn.
    awaitsTurn = context.turnObservation.fromStart && step.inputMode !== 'none';
    if (awaitsTurn) context.turnObservation.unresolvedLeaves += 1;
    const heldForApproval: Array<{ release: () => void; resume: WorkflowStepApprovalResume }> = [];
    const stepExecution: Parameters<WorkflowStepExecutor>[0] = {
      onApprovalHeld: (release, resume) => { heldForApproval.push({ release, resume }); },
      ...(context.turnObservation.fromStart ? { onAgentTurnStarted: (conversationId: string, turnId: string) => {
        if (awaitsTurn) {
          awaitsTurn = false;
          context.turnObservation.unresolvedLeaves -= 1;
        }
        context.turnObservation.ids.add(JSON.stringify([executionTarget.kind, conversationId, turnId]));
      } } : {}),
      runId: context.runId,
      ...(reviewVerification ? { reviewVerification } : {}),
      source: context.source, sourceKey: context.sourceKey, agentEdited: context.agentEdited,
      ...(context.frozenChildrenSavedBy ? { frozenChildrenSavedBy: context.frozenChildrenSavedBy } : {}),
      ...(context.automationCause ? { automationCause: context.automationCause } : {}),
      ...(selectedLeaf.approvalProfileSource ? { workflowApprovalProfileSource: selectedLeaf.approvalProfileSource } : {}),
      startedBy: context.startedBy,
      startReviewedProfile: context.startReviewedProfiles?.get(effectiveStep.id),
      step: effectiveStep,
      ...(turnPurpose === undefined ? {} : { turnPurpose }),
      ...(selectedLeaf.role ? { role: selectedLeaf.role } : {}),
      ...(selectedLeaf.admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1: selectedLeaf.admittedPresetSecretBindingsV1 } : {}),
      ...(selectedLeaf.initialTriggers?.length ? { initialTriggers: selectedLeaf.initialTriggers } : {}),
      ...(stepOrdinal === null ? {} : { stepOrdinal }),
      readSharedSessionTitle: () => {
        const hasContinuation = context.materializedLeaves.some(leaf => leaf.sourceKey === context.sourceKey
          && readWorkflowSessionContinuationProducerV1(leaf) === effectiveStep.id);
        if (!hasContinuation) return undefined;
        if (frame.item) return projectWorkflowLoopItemDisplayLabelV1(frame.item.value) ?? String(frame.item.position);
        return frame.iteration ? String(frame.iteration.position) : context.readRunTitle();
      },
      invocation: { ...invocation, workspace: stepWorkspace,
        ...(preparedStep?.freshSessionWorkspace && preparedStep.poolWorkerStart ? { poolCapacityWait: undefined } : {}) },
      invocationRecordId: admitted.recordId,
      producerBinding,
      conversationBinding,
      ...(context.originSessionId ? { originSessionId: context.originSessionId } : {}),
      ...(context.origin ? { origin: context.origin } : {}),
      ...(onOriginInputOffered ? { onOriginInputOffered,
        readOriginInputControl: async () => await context.deps.store.readControl(context.runId) } : {}),
      ...(recoveryPrevious?.execution ? { recoveryPreviousExecution: recoveryPrevious.execution } : {}),
      ...(previousAttempt?.reason === WORKFLOW_STEP_STOPPED_BY_PERSON ? { recoveryAfterPersonStop: true as const } : {}),
      ...(recoveryPrevious?.workspace?.descriptor
        ? { recoveryPreviousWorkspace: recoveryPrevious.workspace.descriptor }
        : {}),
      ...(isReviewGeneration ? { reviewGeneration: true as const } : {}),
      input: executionInput,
      ...(effectiveStep.decisionMode !== undefined ? { tools: [] as const } : {}),
      execution: selectedExecution,
      ...(selectedLeaf.participant ? { participant: selectedLeaf.participant } : {}),
      executionTarget,
      workspace: resolvedWorkspace,
      ...(workspaceResolution.sessionStartBaseProvenance ? {
        sessionStartBaseProvenance: workspaceResolution.sessionStartBaseProvenance,
      } : {}),
      ...(preparedStep?.preparedStep !== undefined
        ? { preparedStep: preparedStep.preparedStep }
        : {}),
      authorization: context.authorization,
      ...(rejoining && !admitted.execution ? { observationOnly: true } : {}),
      ...(rejoining && isOriginInput && admitted.lifecycle === 'admitting' && admitted.input?.renderedText !== undefined
        ? { offeredOriginText: admitted.input.renderedText } : {}),
      ...(frame.item ? { item: frame.item } : {}),
      ...(frame.iteration ? { iteration: frame.iteration } : {}),
      onPoolCapacityWait,
      beforeInputAdmission,
      onSessionReady: async (correspondence) => {
        durableExecution = correspondence;
        await context.deps.store.commitFact({ key, lifecycle: 'running', execution: correspondence });
        if (conversationBinding.kind === 'shared') await context.deps.store.commitSharedConversation({
          scopeOwnerKey: conversationBinding.scopeOwnerKey, targetClass: conversationBinding.targetClass,
          invocationRecordId: admitted.recordId,
          ...(admitted.recovery?.conversation === 'fresh_agent' && recoveryPrevious?.execution
            ? { replacesExecution: recoveryPrevious.execution } : {}),
        });
        releaseAdmission();
      },
      onInputAccepted: async (correspondence, acceptedAtMs) => {
        if (isOriginInput && (correspondence.kind !== 'session' || correspondence.sessionId !== context.originSessionId
          || (durableExecution && !sameStrictJsonValue(durableExecution, correspondence)))) {
          throw new Error('workflow_invocation_fact_conflict');
        }
        const persistedCorrespondence = correspondence.kind === 'detached_run'
          && durableExecution?.kind === 'detached_run'
          && durableExecution.runId === correspondence.runId
          && durableExecution.localInputId === correspondence.localInputId
          && durableExecution.providerResumeIdentity
          ? { ...correspondence, providerResumeIdentity: durableExecution.providerResumeIdentity }
          : correspondence;
        if (durableExecution?.kind === 'action' && correspondence.kind === 'detached_run') {
          const approval = ActionApprovalRequestCreatedResultSchema.safeParse(durableExecution.output);
          const approvedStart = durableExecution.actionId === 'execution.run.start'
            && approval.success && approval.data.actionId === durableExecution.actionId;
          if ((durableExecution.actionId !== 'execution.run.start' && durableExecution.actionId !== 'execution.run.send')
            || !approvedStart && durableExecution.input.runId !== correspondence.runId
            || durableExecution.localInputId !== correspondence.localInputId) throw new Error('workflow_invocation_fact_conflict');
        }
        durableExecution = persistedCorrespondence;
        const current = await context.deps.store.read(key);
        const lifecycle = isOriginInput && current?.lifecycle === 'cancel_requested' ? 'cancel_requested'
          : current?.lifecycle === 'waiting_for_approval' && current.execution?.kind === 'session'
            && sameStrictJsonValue(current.execution, persistedCorrespondence) ? 'waiting_for_approval' : 'running';
        const observationDeadline = resolveWorkflowObservationDeadline(current?.observationDeadline, step.timeoutMs, acceptedAtMs);
        const committed = await context.deps.store.commitFact({ key, lifecycle, execution: persistedCorrespondence,
          ...(observationDeadline ? { observationDeadline } : {}),
        });
        if (persistedCorrespondence.kind === 'session'
          && (current?.lifecycle === 'admitting' || !sameStrictJsonValue(current?.execution, persistedCorrespondence))) {
          logger.infoFile('[WORKFLOW] Run phase', {
            event: 'workflow_run_phase', phase: 'session_input_accepted', runId: context.runId,
            sessionId: persistedCorrespondence.sessionId, localId: persistedCorrespondence.localInputId,
            timestamp: new Date().toISOString(),
          });
        }
        if (conversationBinding.kind === 'shared') {
          await context.deps.store.commitSharedConversation({
            scopeOwnerKey: conversationBinding.scopeOwnerKey,
            targetClass: conversationBinding.targetClass,
            invocationRecordId: admitted.recordId,
            ...(admitted.recovery?.conversation === 'fresh_agent' && recoveryPrevious?.execution
              ? { replacesExecution: recoveryPrevious.execution } : {}),
          });
        }
        if (executionTarget.kind === 'session') releaseAdmission();
        return committed.observationDeadline?.kind === 'at' ? Date.parse(committed.observationDeadline.expiresAt) : undefined;
      },
      onExecutionObservation: async (observation) => {
        const currentExecution = durableExecution;
        if ('sessionInputAttention' in observation || 'sessionQuotaWait' in observation) {
          if (currentExecution?.kind !== 'session'
            || currentExecution.sessionId !== observation.execution.sessionId
            || currentExecution.localInputId !== observation.execution.localInputId) {
            throw new Error('workflow_invocation_fact_conflict');
          }
          const current = await context.deps.store.read(key);
          if (!current || current.lifecycle !== 'running' && current.lifecycle !== 'waiting_for_approval'
            || context.signal?.aborted) return;
          if ('sessionQuotaWait' in observation) {
            if (current.reason === WORKFLOW_SESSION_QUOTA_WAIT_REASON) return;
            await context.deps.store.commitFact({ key, lifecycle: 'running', ...workflowSessionQuotaWaitFact(observation.sessionQuotaWait) });
            return;
          }
          const lifecycle = observation.sessionInputAttention === null ? 'running' : 'waiting_for_approval';
          const sessionPermissionPending = observation.sessionInputAttention === 'permission';
          const permissionChanged = (current.sessionPermissionPending === true) !== sessionPermissionPending;
          if (current.lifecycle === lifecycle && !permissionChanged && !observation.observationDeadline) return;
          await context.deps.store.commitFact({ key, lifecycle, ...(permissionChanged ? { sessionPermissionPending } : {}),
            ...(observation.observationDeadline ? { observationDeadline: observation.observationDeadline } : {}) });
          return;
        }
        if (observation.execution.kind === 'action') {
          const incoming = observation.execution;
          const consent = observation.setupConsentOutput
            ? readWorkflowProjectSetupConsentHold(incoming.actionId, observation.setupConsentOutput) : null;
          const approval = ActionApprovalRequestCreatedResultSchema.safeParse(incoming.output);
          const creationKey = `workflow:${context.runId}:${admitted.recordId}`;
          const invitationHold = executionTarget.kind === 'session' && selectedLeaf.participant?.kind === 'model'
            && incoming.actionId === 'discussion.invite' && incoming.localInputId === creationKey
            && incoming.actionRequestId === `${creationKey}:discussion.invite`
            && approval.success && approval.data.actionId === 'discussion.invite';
          const detachedStartHold = executionTarget.kind === 'detached_run'
            && (incoming.actionId === 'execution.run.start' || incoming.actionId === 'execution.run.send')
            && incoming.actionRequestId === `${incoming.localInputId}:${incoming.actionId === 'execution.run.start' ? 'execution-run-start' : 'execution-run-send'}`
            && approval.success && approval.data.actionId === incoming.actionId;
          const startupHold = executionTarget.kind === 'session' && incoming.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
            && incoming.actionRequestId === creationKey && incoming.localInputId === creationKey
            && incoming.input.creationKey === creationKey && readWorkflowInvocationActionApprovalV1(incoming) !== null;
          const inputHold = executionTarget.kind === 'session' && isInputAsk(incoming)
            && approval.success && approval.data.actionId === incoming.actionId;
          const approvalHold = invitationHold || detachedStartHold || startupHold || inputHold;
          const invitationToStartup = currentExecution?.kind === 'action' && currentExecution.actionId === 'discussion.invite'
            && incoming.actionId === 'session.spawn_new' && incoming.actionRequestId === creationKey
            && currentExecution.localInputId === creationKey && incoming.input.creationKey === creationKey;
          const current = await context.deps.store.read(key);
          // The receiver proved the previous startup had no effect. Its next
          // operation may change, while the admitted Session identity stays fixed.
          const retryingPoolStart = current?.lifecycle === 'waiting_for_capacity' && current.poolCapacityWait
            && incoming.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && incoming.actionRequestId === creationKey
            && currentExecution?.kind === 'action'
            && currentExecution.awaitedOperations?.[0]?.serverId === incoming.awaitedOperations?.[0]?.serverId;
          if (currentExecution && !invitationToStartup && (currentExecution.kind !== 'action'
            || currentExecution.actionId !== incoming.actionId || currentExecution.actionRequestId !== incoming.actionRequestId
            || !sameStrictJsonValue(currentExecution.input, incoming.input)
            || !retryingPoolStart && !sameStrictJsonValue(currentExecution.awaitedOperations, incoming.awaitedOperations))) {
            throw new Error('workflow_invocation_fact_conflict');
          }
          if (!approvalHold && incoming.actionId !== (executionTarget.kind === 'session' ? 'session.spawn_new' : 'execution.run.start')
            || incoming.awaitedOperations?.some(operation => operation.machineId !== resolvedWorkspace.machineId)) {
            throw new Error('workflow_invocation_fact_conflict');
          }
          if (current?.lifecycle === 'cancel_requested' || current?.lifecycle === 'cancelled'
            || context.signal?.aborted) return;
          durableExecution = incoming;
          await context.deps.store.commitFact({ key, lifecycle: approvalHold ? 'waiting_for_approval' : consent ? 'needs_attention' : 'running', execution: incoming,
            ...(approvalHold ? { reason: 'approval_required' } : consent ? { reason: consent.code } : {}) });
          return;
        }
        if (currentExecution && (
          currentExecution.kind !== 'action' && (currentExecution.kind !== 'detached_run'
          || currentExecution.runId !== observation.execution.runId
          || currentExecution.localInputId !== observation.execution.localInputId)
          || currentExecution.kind === 'action' && ((currentExecution.actionId !== 'execution.run.start' && currentExecution.actionId !== 'execution.run.send')
            || currentExecution.localInputId !== observation.execution.localInputId)
        )) {
          throw new Error('workflow_invocation_fact_conflict');
        }
        const existingIdentity = currentExecution?.kind === 'detached_run'
          ? currentExecution.providerResumeIdentity
          : undefined;
        const observedIdentity = observation.execution.providerResumeIdentity;
        if (existingIdentity && observedIdentity
          && !sameStrictJsonValue(existingIdentity, observedIdentity)) {
          throw new Error('workflow_invocation_fact_conflict');
        }
        const mergedExecution = {
          ...(currentExecution?.kind === 'detached_run' ? currentExecution : {}),
          ...observation.execution,
          ...(existingIdentity ? { providerResumeIdentity: existingIdentity } : {}),
        } as Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'detached_run' }>;
        durableExecution = mergedExecution;
        await context.deps.store.commitFact({
          key,
          lifecycle: 'running',
          execution: mergedExecution,
          ...(observation.observationDeadline ? { observationDeadline: observation.observationDeadline } : {}),
          ...(observation.usage ? { usage: observation.usage } : {}),
        });
      },
      ...(context.signal ? { signal: context.signal } : {}),
    };
    try {
      execution = await context.deps.executeStep(stepExecution);
      const readPendingApproval = () => {
        if (execution.kind !== 'needs_attention' || execution.code !== 'approval_required' && execution.code !== 'approval_unavailable'
          || durableExecution?.kind !== 'action') return null;
        const approval = ActionApprovalRequestCreatedResultSchema.safeParse(durableExecution.output);
        return approval.success ? { code: execution.code, held: durableExecution, approval: approval.data } : null;
      };
      const pending = readPendingApproval();
      const observeApproval = context.deps.action?.observeApproval;
      if (pending && observeApproval) {
        // The Run waits for the person's answer as an Action step does. The step
        // executor then settles the held input from the recorded decision.
        await context.holds.track(() => observeApproval({ artifactId: pending.approval.artifactId,
          actionRequestId: pending.held.actionRequestId, actionId: pending.approval.actionId,
          authorization: context.authorization, signal: context.signal ?? new AbortController().signal }));
        assertWorkflowAbortSignal(context);
        const invocation = { ...stepExecution.invocation, execution: pending.held };
        const held = heldForApproval.at(-1);
        execution = held ? await held.resume(invocation) : await context.deps.executeStep({ ...stepExecution, invocation });
      }
      const unsettled = readPendingApproval();
      // Without an answer the same existing Artifact stays with the parked Run.
      if (unsettled) throw new WorkflowControlBoundary('paused', unsettled.code);
    } finally {
      for (const { release } of heldForApproval) release();
    }
    const personStopped = execution.kind === 'cancelled' && execution.code === WORKFLOW_STEP_STOPPED_BY_PERSON;
    if (execution.kind === 'failed' && isSplitWorkflowSessionReviewStep(executionInput)) {
      execution = projectWorkflowSessionReviewResult({ input: executionInput, signal: context.signal }, execution);
    }
    if (execution.kind === 'completed') {
      const observedStepImageCount = workflowBlockResultValuePath(step).length > 0 ? execution.consumedImageCount : undefined;
      const refusalFact = projectWorkflowRefusedToolNotice(execution.refusalNotice);
      let result: WorkflowJsonValue;
      let publishedResult: WorkflowJsonValue | undefined;
      try {
        const published = !isReviewGeneration && step.pauseForReview ? await context.deps.store.read(key) : undefined;
        publishedResult = published?.review?.resultSource?.kind === 'published' ? published.result : undefined;
        result = publishedResult !== undefined
          ? validateStepResult(step, readWorkflowStepResult(step, publishedResult).value, 'typed')
          : validateStepResult(step, execution.result, execution.resultEncoding ?? 'raw_text');
        result = storeWorkflowStepResult(step, result, observedStepImageCount);
      } catch (error) {
        if (error instanceof WorkflowLeafFailure) {
          if (classifyWorkflowReviewEntryV1({ mayEnterReview: true, pauseForReview: step.pauseForReview === true,
            isGeneration: isReviewGeneration, inputCompleted: true,
            observation: { kind: 'failed', code: error.code } }) === 'waiting_for_review') {
            const row = await enterReview({ key, lifecycle: 'waiting_for_review', reason: error.code,
              ...(error.resultFailureReason ? { reasonMessage: error.resultFailureReason } : {}),
              ...(execution.usage ? { usage: execution.usage } : {}),
              ...(execution.replyOutcome ? { replyOutcome: execution.replyOutcome } : {}) }, context, () => {
              nativeTerminalCommitted = true;
              releaseAdmission();
            });
            await awaitReviewedInvocation(row, context);
            return await executeStepBlock(step, scope, frame, context, parentKey, memberOrdinal, supplementalInputValues, metricReactionCrossing);
          }
          const failedInvocation = await context.deps.store.commitFact({
            key,
            lifecycle: 'failed',
            reason: error.code,
            ...(error.resultFailureReason ? { reasonMessage: error.resultFailureReason } : {}),
            ...(execution.usage ? { usage: execution.usage } : {}),
            ...(execution.replyOutcome ? { replyOutcome: execution.replyOutcome } : {}),
          });
          nativeTerminalCommitted = true;
          throw new WorkflowLeafFailure(
            persistedFailure(failedInvocation, context.automationCause)!.state,
            error.code, error.collectable, error.resultFailureReason,
          );
        }
        throw error;
      }
      const checkFailure = readWorkflowTestStepCheckFailureV1(context.definition.purpose, step, result);
      if (checkFailure) {
        const failed = await context.deps.store.commitFact({
          key, lifecycle: 'failed', reason: checkFailure.code, reasonMessage: checkFailure.message, result,
          ...(execution.usage ? { usage: execution.usage } : {}),
          ...(execution.replyOutcome ? { replyOutcome: execution.replyOutcome } : {}),
        });
        nativeTerminalCommitted = true;
        throw persistedFailure(failed, context.automationCause)!;
      }
      let reportOutcome: WorkflowProgressEnvelopeV1['reportOutcome'];
      const settleStepResult = context.deps.settleStepResult;
      if (settleStepResult && !context.seed && !context.selectedTestScopes) {
        const sessionId = publishedResult === undefined && durableExecution?.kind === 'session'
          ? durableExecution.sessionId : undefined;
        result = await context.holds.track(() => settleStepResult({
          step, invocation: admitted, execution: stepExecution, sessionId, result,
          ...(step.reportFile ? { recordReportOutcome: outcome => { reportOutcome = outcome; } } : {}),
        }));
      }
      if (classifyWorkflowReviewEntryV1({ mayEnterReview: true, pauseForReview: step.pauseForReview === true,
        isGeneration: isReviewGeneration, inputCompleted: true, observation: { kind: 'completed' } }) === 'waiting_for_review') {
        const row = await enterReview({ key, lifecycle: 'waiting_for_review', result,
          ...(reportOutcome ? { reportOutcome } : {}),
          ...refusalFact,
          ...(observedStepImageCount !== undefined ? { observedStepImageCount } : {}),
          review: { resultSource: { kind: 'execution_input' } },
          ...(execution.usage ? { usage: execution.usage } : {}),
          ...(execution.replyOutcome ? { replyOutcome: execution.replyOutcome } : {}) }, context, () => {
          nativeTerminalCommitted = true;
          releaseAdmission();
        });
        await awaitReviewedInvocation(row, context);
        return await executeStepBlock(step, scope, frame, context, parentKey, memberOrdinal, supplementalInputValues, metricReactionCrossing);
      }
      const reviewerFailure = durableExecution?.kind === 'session' || isSplitWorkflowSessionReviewStep(executionInput)
        ? readWorkflowSessionReviewFailure(executionInput, readWorkflowStepResult(step, result).value) : null;
      const advances = !reviewerFailure && !isReviewGeneration && canAdvanceCompletedFrontier(step, scope, context, parentKey, memberOrdinal);
      await context.deps.store.commitFact({
        key,
        lifecycle: reviewerFailure ? 'failed' : 'completed',
        result,
        ...(reportOutcome ? { reportOutcome } : {}),
        ...(reviewerFailure ? {
          reason: reviewerFailure.code,
          ...(reviewerFailure.message !== undefined ? { reasonMessage: reviewerFailure.message } : {}),
          ...(reviewerFailure.runtimeIssueV1 ? { runtimeIssueV1: reviewerFailure.runtimeIssueV1 } : {}),
          ...(reviewerFailure.failureCause ? { failureCause: reviewerFailure.failureCause } : {}),
        } : refusalFact),
        ...(observedStepImageCount !== undefined ? { observedStepImageCount } : {}),
        ...(advances ? { advanceFrontierTo: Number(memberOrdinal) + 1 } : {}),
        ...(isReviewGeneration ? { review: { resultSource: { kind: 'execution_input' as const } } } : {}),
        ...(execution.usage ? { usage: execution.usage } : {}),
        ...(execution.replyOutcome ? { replyOutcome: execution.replyOutcome } : {}),
      });
      nativeTerminalCommitted = true;
      return result;
    }
    if (rejoining && !durableExecution && execution.kind === 'needs_attention' && execution.code === WORKFLOW_INPUT_NOT_SENT) {
      // Nobody was asked yet, so the step starts again. The same record keeps the same input id.
      await context.deps.store.commitFact({ key, lifecycle: 'pending' });
      nativeTerminalCommitted = true;
      releaseAdmission();
      return await executeStepBlock(step, scope, frame, context, parentKey, memberOrdinal, supplementalInputValues, metricReactionCrossing);
    }
    const generationContinuationRefused = execution.kind === 'needs_attention' && !rejoining && !durableExecution
      && (execution.code === 'continuation_unavailable' || execution.code === 'workflow_conversation_unavailable');
    const failureCause = 'failureCause' in execution ? execution.failureCause : undefined;
    if (classifyWorkflowReviewEntryV1({ mayEnterReview: !context.signal?.aborted, pauseForReview: step.pauseForReview === true,
      isGeneration: isReviewGeneration, inputCompleted: false, observation: execution,
      continuationRefusedBeforeAdmission: generationContinuationRefused }) === 'waiting_for_review') {
      const row = await enterReview({ key, lifecycle: 'waiting_for_review', reason: execution.code,
        ...(failureCause ? { failureCause } : {}),
        ...((execution.kind === 'failed' || execution.kind === 'needs_attention') && execution.runtimeIssueV1 ? { runtimeIssueV1: execution.runtimeIssueV1 } : {}),
        ...(execution.kind === 'failed' && execution.reasonDetails ? { reasonDetails: execution.reasonDetails } : {}),
        ...(execution.kind === 'failed' && execution.message !== undefined ? { reasonMessage: execution.message } : {}),
        ...(execution.usage ? { usage: execution.usage } : {}),
        ...(execution.replyOutcome ? { replyOutcome: execution.replyOutcome } : {}) }, context, () => {
        nativeTerminalCommitted = true;
        releaseAdmission();
      });
      await awaitReviewedInvocation(row, context);
      return await executeStepBlock(step, scope, frame, context, parentKey, memberOrdinal, supplementalInputValues, metricReactionCrossing);
    }
    if (personStopped) {
      execution = { ...execution, ...workflowPersonStoppedStepOutcome(step,
        stopsWorkflowOwnedWork(context.signal) || await context.deps.store.readControl(context.runId) === 'cancel_requested') };
    }
    if (execution.kind === 'cancelled' && !waitingAfterStartupRefusal && durableExecution?.kind === 'action'
      && durableExecution.actionId === 'session.spawn_new') {
      // Ending startup observation before input admission does not end the
      // original spawn. Recovery must observe that operation and handle any
      // Session it creates before this leaf can release custody.
      if (failureCause) {
        const abort = classifyWorkflowAbort(context.signal);
        await context.deps.store.commitFact({ key, lifecycle: 'cancel_requested',
          reason: abort === 'fail_stop' ? failStopCausalReason(context.signal) : execution.code, failureCause });
        if (abort === 'cancelled') throw new WorkflowControlBoundary('cancelled');
      }
      throw new WorkflowRuntimeInterruption();
    }
    const failStopClosure = classifyWorkflowAbort(context.signal) === 'fail_stop';
    if (isOriginInput && execution.kind === 'cancelled' && execution.code === 'workflow_origin_input_withdrawn') {
      const control = await context.deps.store.readControl(context.runId);
      if (control === 'pause_requested' && !context.signal?.aborted) {
        await context.deps.store.commitFact({ key, lifecycle: 'pending' });
        throw new WorkflowControlBoundary('paused');
      }
    }
    if (!failStopClosure && isOriginInput && !durableExecution && execution.kind === 'needs_attention' && execution.code === 'held_by_person') {
      await context.deps.store.commitFact({ key, lifecycle: 'needs_attention', reason: execution.code, reasonMessage: execution.message });
      throw new WorkflowControlBoundary('paused', execution.code);
    }
    const unresolvedOrigin = isOriginInput && execution.kind === 'needs_attention'
      ? await context.deps.store.read(key) : undefined;
    if (isOriginInput && execution.kind === 'needs_attention'
      && (unresolvedOrigin?.lifecycle === 'admitting' || unresolvedOrigin?.lifecycle === 'cancel_requested'
        || execution.code === 'workflow_origin_input_withdrawal_unavailable' || execution.code === 'workflow_origin_input_stop_pending')) {
      const current = unresolvedOrigin;
      const control = await context.deps.store.readControl(context.runId);
      await context.deps.store.commitFact({ key,
        lifecycle: current?.lifecycle === 'cancel_requested' || control === 'cancel_requested' || context.signal?.aborted
          ? 'cancel_requested' : current?.lifecycle ?? 'admitting', reason: execution.code });
      throw new WorkflowLeafFailure('interrupted', execution.code);
    }
    const reason = failStopClosure
      ? failStopCausalReason(context.signal)
      : execution.code;
    const failed = await context.deps.store.commitFact({
      key,
      lifecycle: failStopClosure ? 'cancelled' : execution.kind,
      reason,
      ...(failureCause && (reason === execution.code || execution.kind === 'cancelled') ? { failureCause } : {}),
      ...((execution.kind === 'failed' || execution.kind === 'needs_attention') && execution.runtimeIssueV1 && reason === execution.code
        ? { runtimeIssueV1: execution.runtimeIssueV1 } : {}),
      ...(execution.kind === 'failed' && execution.reasonDetails && reason === execution.code
        ? { reasonDetails: execution.reasonDetails } : {}),
      ...((execution.kind === 'failed' || execution.kind === 'needs_attention') && execution.message !== undefined
        ? { reasonMessage: execution.message } : {}),
      ...(execution.usage ? { usage: execution.usage } : {}),
      ...(execution.replyOutcome ? { replyOutcome: execution.replyOutcome } : {}),
    });
    nativeTerminalCommitted = personStopped || execution.kind === 'failed' || execution.kind === 'cancelled';
    if (context.signal?.aborted && context.signal.reason instanceof WorkflowLeafFailure) {
      throw context.signal.reason;
    }
    const retainedFailure = persistedFailure(failed, context.automationCause);
    throw new WorkflowLeafFailure(
      retainedFailure?.state ?? 'interrupted',
      execution.code ?? execution.kind,
      execution.kind === 'failed',
      undefined, retainedFailure?.reasonMessage, retainedFailure?.failureCause,
    );
  } catch (error) {
    if (error instanceof WorkflowSessionTargetUnavailable) {
      if (awaitsTurn) context.turnObservation.unresolvedLeaves -= 1;
      assertWorkflowAbortSignal(context);
      const current = await context.deps.store.read(key);
      assertWorkflowAbortSignal(context);
      if (current?.workspace?.poolWorkerStart) {
        await context.deps.store.commitFact({ key, lifecycle: 'pending', retireRefusedPoolStartup: error.machineId });
      }
    } else if (executionTarget.kind === 'detached_run' && !nativeTerminalCommitted) {
      admissionFailure = { error };
    }
    throw error;
  } finally {
    // A shared detached conversation has no native prompt queue. Keep its
    // coordinator frontier closed until the exact row-local result or terminal
    // fact is durable, not merely until provider acceptance.
    // Unresolved native effects close this key for the remainder of this
    // coordinator run. Wake waiters with the same interruption, not permission
    // to dispatch onto an execution whose exact terminal fact is unavailable.
    releaseAdmission(admissionFailure);
  }
}

function validateStepResult(
  step: WorkflowStep,
  result: WorkflowJsonValue | undefined,
  encoding: 'raw_text' | 'typed',
): WorkflowJsonValue {
  const observation = encoding === 'typed'
    ? { encoding, value: result ?? null }
    : typeof result === 'string'
      ? { encoding, value: result }
      : null;
  if (!observation) throw new WorkflowLeafFailure('interrupted', 'invalid_result_contract', true);
  const decoded = decodeWorkflowStepResultObservation(step, observation);
  if (!decoded.ok) {
    throw new WorkflowLeafFailure('interrupted', observation.encoding === 'raw_text'
      ? readWorkflowSessionReplyFailureCode(observation.value, 'invalid_result_contract') : 'invalid_result_contract',
    true, decoded.reason);
  }
  return decoded.value;
}

async function executeLoop(
  block: Extract<WorkflowBlock, { kind: 'loop' }>,
  scope: WorkflowInvocationPath['scope'],
  frame: Frame,
  context: ExecutionContext,
  parentKey?: string,
  memberOrdinal = '0',
): Promise<void> {
  const repetition = block.repetition;
  const initialLoopKey = workflowInvocationKey({ runId: context.runId, blockId: block.id, scope, attempt: 0 });
  const existingLoop = await context.deps.store.readCurrent({
    runId: context.runId,
    blockId: block.id,
    scope,
    memberOrdinal,
    ...(parentKey ? { parentKey } : {}),
  });
  const loopKey = existingLoop?.key ?? initialLoopKey;
  const persistedLoop = existingLoop?.container?.kind === 'loop'
    ? existingLoop.container
    : undefined;
  let loopProgress: Extract<WorkflowContainerProgressV1, { kind: 'loop' }>;
  let count: number;
  let items: readonly WorkflowJsonValue[] | undefined;
  if (repetition.kind === 'count') {
    if (persistedLoop && persistedLoop.mode !== 'count') {
      throw new WorkflowInputResolutionError('invalid_reference_scope');
    }
    const source = persistedLoop?.mode === 'count'
      ? persistedLoop.source
      : await resolveLoopSourceSelection(repetition.count, frame, context);
    const resolved = await resolveSelectedLoopSource(source, frame, context);
    if (typeof resolved !== 'number' || !Number.isSafeInteger(resolved) || resolved < 0) {
      throw new WorkflowInputResolutionError('invalid_reference_scope');
    }
    count = resolved;
    if (persistedLoop?.mode === 'count' && Number(persistedLoop.count) !== count) {
      throw new WorkflowInputResolutionError('invalid_reference_scope');
    }
    loopProgress = persistedLoop ?? {
      kind: 'loop', mode: 'count', source, count: String(count),
      nextMemberIndex: '0', nextBodyBlockOrdinal: '0',
    };
  } else if (repetition.kind === 'items') {
    if (persistedLoop && persistedLoop.mode !== 'items') {
      throw new WorkflowInputResolutionError('invalid_reference_scope');
    }
    const source = persistedLoop?.mode === 'items'
      ? persistedLoop.source
      : await resolveLoopSourceSelection(repetition.items, frame, context);
    const resolved = await resolveSelectedLoopSource(source, frame, context);
    if (!Array.isArray(resolved)) throw new WorkflowInputResolutionError('invalid_reference_scope');
    items = resolved;
    count = items.length;
    if (persistedLoop?.mode === 'items' && Number(persistedLoop.itemCount) !== count) {
      throw new WorkflowInputResolutionError('invalid_reference_scope');
    }
    loopProgress = persistedLoop ?? {
      kind: 'loop', mode: 'items', source, itemCount: String(count),
      nextMemberIndex: '0', nextBodyBlockOrdinal: '0',
    };
  } else {
    if (persistedLoop && persistedLoop.mode !== repetition.kind) {
      throw new WorkflowInputResolutionError('invalid_reference_scope');
    }
    if (typeof repetition.maxIterations !== 'number') throw new WorkflowInputResolutionError('invalid_input');
    count = repetition.maxIterations;
    loopProgress = persistedLoop ?? {
      kind: 'loop', mode: repetition.kind,
      nextMemberIndex: '0', nextBodyBlockOrdinal: '0',
    };
  }

  const persistedMemberIndex = Number(loopProgress.nextMemberIndex);
  const persistedBodyOrdinal = Number(loopProgress.nextBodyBlockOrdinal);
  const iterationWidth = block.body.length + (repetition.kind === 'evaluate' ? 1 : 0);
  if (!Number.isSafeInteger(persistedMemberIndex) || persistedMemberIndex < 0 || (repetition.kind !== 'until' && persistedMemberIndex > count)
    || !Number.isSafeInteger(persistedBodyOrdinal) || persistedBodyOrdinal < 0
    || persistedBodyOrdinal > iterationWidth) {
    throw new WorkflowInputResolutionError('invalid_reference_scope');
  }

  await ensureAndCommitContainer(block, scope, context, parentKey, memberOrdinal, async (activeLoopKey) => {
    const loopRecord = await context.deps.store.read(activeLoopKey);
    if (!loopRecord) throw new WorkflowRuntimeInterruption();
    const failStopReason = `container_fail_stop:${loopRecord.recordId}`;
    const nextLoopProgress = (
      nextMemberIndex: number,
      nextBodyBlockOrdinal: number,
      outcome?: WorkflowLoopOutcomeV1,
    ) => ({
      ...loopProgress,
      nextMemberIndex: String(nextMemberIndex),
      nextBodyBlockOrdinal: String(nextBodyBlockOrdinal),
      ...(outcome ? { closing: { code: 'loop_completed' as const, outcome } } : {}),
    });
    const commitLoopProgress = async (
      nextMemberIndex: number,
      nextBodyBlockOrdinal: number,
      outcome?: WorkflowLoopOutcomeV1,
    ): Promise<void> => {
      loopProgress = nextLoopProgress(nextMemberIndex, nextBodyBlockOrdinal, outcome);
      await context.deps.store.commitFact({ key: loopKey, lifecycle: 'running', container: loopProgress });
    };
    if (repetition.kind === 'items') {
      const selectedItems = items!;
      const failStop = new AbortController();
      const turn = repetition.execution === 'parallel'
        ? await createParallelStepSemaphore(block, scope, context, persistedLoop !== undefined) : undefined;
      const scopedContext = turn ? { ...context, oneAtATime: turn.semaphore } : context;
      const itemContext = repetition.failurePolicy === 'fail_stop'
        ? withAbortSignal(scopedContext, failStop.signal)
        : { ...scopedContext, settlesCaughtFailures: true };
      const parentKey = activeLoopKey;
      const pipelines = selectedItems.map((value, index) => {
        const displayLabel = projectWorkflowLoopItemDisplayLabelV1(value);
        return { value, index, memberOrdinal: String(index),
          source: { kind: 'item' as const, index: String(index), ...(displayLabel === undefined ? {} : { displayLabel }) },
          scope: [...scope, { kind: 'iteration' as const, blockId: block.id, index }] };
      });
      const scheduledPipelines = await orderPipelinesForRecovery(pipelines, context, activeLoopKey, frame, repetition.failurePolicy === 'collect_outcomes', turn?.reservation);
      const advanceMemberFrontier = createMemberFrontier(Number(loopProgress.nextMemberIndex), async (next) => await commitLoopProgress(next, 0));
      let personStopHold: WorkflowLeafFailure | undefined;
      const runItem = async ({ value, index, source, scope: itemScope }: typeof pipelines[number]) => {
        if (failStop.signal.aborted) {
          await closeWaitingAfterFailStop({ owner: block, scope: itemScope, context: itemContext, parentKey, memberOrdinal: String(index), reason: failStopReason });
          throw failStop.signal.reason;
        }
        const item = { value, index, position: index + 1, count: selectedItems.length };
        const iteration = {
          index,
          position: index + 1,
          count: selectedItems.length,
          stopReason: null,
        };
        const itemFrame = childFrame(frame, Number(memberOrdinal), { item, iteration });
        itemFrame.loop = { blockId: block.id, kind: 'items', execution: repetition.execution, ownerKey: activeLoopKey, index };
        try {
          await executeBodyFrame({
            owner: block,
            source,
            blocks: block.body,
            scope: itemScope,
            frame: itemFrame,
            context: itemContext,
            parentKey: loopKey,
            memberOrdinal: String(index),
            ...(repetition.failurePolicy === 'fail_stop' ? { failStopReason } : {}),
            onFrameStarted: async () => await advanceMemberFrontier(index + 1),
          });
          if (itemFrame.collectedFailures) frame.collectedFailures = true;
        } catch (error) {
          if (isWorkflowPersonStopHold(error)) {
            if (repetition.execution !== 'parallel') throw error;
            personStopHold ??= error;
            return;
          }
          if (!(error instanceof WorkflowLeafFailure && error.collectable)) context.admissionGate.closeUnclaimedReservations(error);
          if (error instanceof WorkflowControlBoundary || error instanceof WorkflowRuntimeInterruption) throw error;
          if (repetition.failurePolicy === 'fail_stop'
            || !(error instanceof WorkflowLeafFailure && error.collectable)) {
            if (!failStop.signal.aborted) failStop.abort(new WorkflowFailStopClosure(failStopReason, error));
            throw error;
          }
          frame.collectedFailures = true;
        }
      };
      if (repetition.execution === 'parallel') {
        const runWorker = async (nextPipeline: () => Promise<typeof pipelines[number] | undefined>): Promise<void> => {
          for (let pipeline = await nextPipeline(); pipeline; pipeline = await nextPipeline()) {
            assertWorkflowAbortSignal(itemContext);
            const scope = pipeline.scope;
            await runItem(pipeline).finally(() => turn?.reservation?.release(scope));
          }
        };
        let nextPipelineIndex = 0;
        const workerCount = repetition.maxConcurrent === undefined
          ? scheduledPipelines.length
          : Math.min(repetition.maxConcurrent, scheduledPipelines.length);
        let scheduling = Promise.resolve();
        const nextPipeline = async () => {
          const index = nextPipelineIndex++;
          const pipeline = scheduledPipelines[index];
          const waiting = scheduledPipelines[nextPipelineIndex];
          // Item input is lazy: only the immediately reached unstarted member
          // is durable while every authored worker slot is occupied.
          if (!pipeline || !waiting || repetition.maxConcurrent === undefined || index + 1 < workerCount) {
            return pipeline;
          }
          const persist = scheduling.then(async () => {
            assertWorkflowAbortSignal(itemContext);
            await persistWaitingForCapacity({ owner: block, source: waiting.source,
              scope: waiting.scope, context: itemContext, parentKey, memberOrdinal: waiting.memberOrdinal });
          });
          scheduling = persist.catch(() => undefined);
          await persist;
          return pipeline;
        };
        const itemSettlements = await Promise.allSettled(
          Array.from({ length: workerCount }, () => runWorker(nextPipeline)),
        );
        const rejectedItem = itemSettlements.find(
          (settlement): settlement is PromiseRejectedResult => settlement.status === 'rejected',
        );
        if (rejectedItem) {
          throw failStop.signal.reason instanceof WorkflowFailStopClosure
            ? failStop.signal.reason.original
            : failStop.signal.reason ?? rejectedItem.reason;
        }
      }
      else for (const pipeline of scheduledPipelines) await runItem(pipeline);
      if (personStopHold) throw personStopHold;
      return;
    }
    if (loopProgress.closing) return;
    let evaluatorOutcomes: WorkflowJsonValue[] | undefined;

    for (let index = persistedMemberIndex; repetition.kind === 'until' || index < count; index += 1) {
      const iterationScope = [...scope, { kind: 'iteration' as const, blockId: block.id, index }];
      const iterationPath = { blockId: block.id, scope: iterationScope };
      const seedPosition = context.seed?.classify(iterationPath);
      if (seedPosition === 'before') continue;
      if (seedPosition === 'after' && context.seed?.kind === 'test_step') break;
      const loopResults = context.seed?.results ?? context.deps.store;
      const iteration = { index, position: index + 1, count, stopReason: null };
      const iterationFrame = childFrame(frame, Number(memberOrdinal), { iteration });
      iterationFrame.loop = { blockId: block.id, kind: repetition.kind, ownerKey: activeLoopKey, index };
      iterationFrame.blocks = repetition.kind === 'evaluate' ? [...block.body, repetition.evaluator] : block.body;
      const admission = await executeBodyFrame({
        owner: block,
        ...(repetition.kind === 'until' ? { boundedIteration: {
          index, loopAcceptedAtMs: loopRecord.acceptedAtMs, admittedInSource: seedPosition === 'enclosing' || seedPosition === 'selected',
        } } : {}),
        source: { kind: 'iteration', index: String(index) },
        blocks: block.body,
        scope: iterationScope,
        frame: iterationFrame,
        context,
        parentKey: loopKey,
        memberOrdinal: String(index),
        afterBlocks: repetition.kind === 'evaluate'
          && (context.seed?.kind !== 'test_step' || context.seed.shouldExecute({
            blockId: repetition.evaluator.id, scope: iterationScope,
          }))
          ? (iterationFrameKey) => executeSequenceBlock(
            iterationFrame.blocks, readWorkflowMemberPositionV1(iterationFrame, block.body.length),
            iterationScope, iterationFrame, context, iterationFrameKey,
            async () => {
              if (evaluatorOutcomes === undefined) {
                evaluatorOutcomes = [];
                const readOutcome = async (prior: number) => {
                  const mock = context.seed?.kind === 'test_step' ? context.seed.readMock({
                    blockId: repetition.evaluator.id,
                    scope: [...scope, { kind: 'iteration', blockId: block.id, index: prior }],
                  }) : undefined;
                  const historical = mock === undefined ? await readWorkflowLoopBodyFrame({ runId: context.runId, store: loopResults, frame: iterationFrame, index: prior }) : undefined;
                  const evaluator = mock ?? (historical ? await resolveWorkflowProducerInFrame({ runId: context.runId, store: loopResults,
                    frame: historical, blockId: repetition.evaluator.id }) : undefined);
                  if (evaluator === undefined && context.seed?.kind === 'test_step' && repetition.history === 'latest') return undefined;
                  return await readWorkflowEvaluatorAnswer(repetition.evaluator, evaluator, loopResults, iterationFrame, context.deps.sessionContext);
                };
                if (repetition.history === 'all') {
                  const reconstructed = await Promise.all(Array.from({ length: index }, (_, prior) => readOutcome(prior)));
                  evaluatorOutcomes.push(...reconstructed.filter(value => value !== undefined));
                } else if (repetition.history === 'latest') {
                  for (let prior = index - 1; prior >= 0; prior -= 1) {
                    const answer = await readOutcome(prior);
                    if (answer !== undefined) {
                      evaluatorOutcomes.push(answer);
                      break;
                    }
                  }
                }
              }
              const selectedEvaluatorHistory = repetition.history === 'none'
                ? []
                : repetition.history === 'latest'
                  ? evaluatorOutcomes.slice(-1)
                  : [...evaluatorOutcomes];
              return selectedEvaluatorHistory.length === 0
                ? [] : [{ kind: 'evaluation_history', evaluations: selectedEvaluatorHistory }];
            },
          )
          : undefined,
      });
      if (admission !== undefined) {
        loopProgress = nextLoopProgress(index, 0, { kind: admission, rounds: index });
        return loopProgress;
      }
      if (iterationFrame.collectedFailures) frame.collectedFailures = true;
      if (seedPosition === 'enclosing' && context.seed?.kind === 'test_step') {
        loopProgress = nextLoopProgress(index + 1, 0);
        return loopProgress;
      }
      if (repetition.kind === 'until') {
        // The completed body keeps its admitted settings. Closing reads the current limit,
        // just as the next admission reads the current count and time limits.
        const { count: currentCount } = await readWorkflowUntilBounds(block, context, undefined);
        const stopFrame = { ...iterationFrame, iteration: { ...iteration, count: currentCount } };
        const stop = await evaluateWorkflowStopCondition(
          repetition.stopWhen,
          createResolutionRuntime(context.inputs, stopFrame, context.deps.store, context.deps.sessionContext),
        );
        if (stop.matched) {
          loopProgress = nextLoopProgress(index + 1, 0,
            { kind: 'stop_condition', ...(stop.arm === undefined ? {} : { arm: stop.arm }) });
          return loopProgress;
        }
        await commitLoopProgress(index + 1, 0);
      }
      if (repetition.kind === 'evaluate') {
        const evaluator = await resolveWorkflowProducerInFrame({ runId: context.runId,
          store: loopResults, frame: iterationFrame, blockId: repetition.evaluator.id });
        const decision = await readWorkflowEvaluatorAnswer(repetition.evaluator, evaluator, loopResults, iterationFrame, context.deps.sessionContext);
        if (evaluator?.lifecycle === 'failed' && decision === undefined) frame.collectedFailures = true;
        if (decision !== undefined) evaluatorOutcomes?.push(decision);
        const normalized = isWorkflowJsonObject(decision) ? decision.decision : decision;
        if (decision !== undefined && typeof normalized !== 'string') throw new WorkflowLeafFailure('failed', 'invalid_result_contract');
        // Declared membership is enforced by the shared result codec.
        const stops = typeof normalized === 'string' && normalized !== 'continue';
        const outcome = stops
          ? { kind: 'decision' as const, value: normalized,
            ...(isWorkflowJsonObject(decision) && typeof decision.reason === 'string' ? { reason: decision.reason } : {}) }
          : index === count - 1 ? { kind: 'exhausted' as const, rounds: count } : undefined;
        if (stops || index === count - 1) {
          loopProgress = nextLoopProgress(index + 1, 0, outcome);
          return loopProgress;
        }
        await commitLoopProgress(index + 1, 0, outcome);
      }
      if (repetition.kind === 'count') {
        if (index + 1 === count) {
          loopProgress = nextLoopProgress(index + 1, 0);
          return loopProgress;
        }
        await commitLoopProgress(index + 1, 0);
      }
    }
    return undefined;
  }, loopProgress);
}
