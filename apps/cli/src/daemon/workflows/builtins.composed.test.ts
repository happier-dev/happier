import { WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserOpenViewCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { projectReviewBeforeAfterV1 } from '@happier-dev/protocol/reviews/reviewBeforeAfterV1';
import { projectReviewTryItExpectationsV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { WorkflowReviewCaptureResultV1Schema } from '@happier-dev/protocol/workflows/workflowDiscussionCaptureV1';
import { captureReviewComparisonWorkflowV1, selectReviewComparisonScenariosV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { createAccountInvocationContext } from '@/plugins/runtime/invocation/createAccountInvocationContext';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol';
import { createUnavailablePluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { createTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createDaemonExternalActionContributedInvoker, createDaemonExternalActionContributedApprovalReplay } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { PluginMachineMaterializationExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { parseWorkflowReadingReportV1 } from '@happier-dev/protocol/workflows/commandOutputV1';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { GITHUB_COMMENT_CREATE_ACTION_REF_V1 } from '@happier-dev/plugins-scm-github/connected-account-service';
import { readSpawnOutgoingAllowed } from '@/api/machine/rpcHandlers.mcpServers';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { buildActionExecuteResultFromRecordedApprovalExecution } from '@happier-dev/protocol/actions/actionExecutor';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { TodoItemV1Schema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { WORKFLOW_CONTINUATION_REVISION_RESULT_V1, WORKFLOW_FINAL_REPORT_RESULT_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { supportsWorkflowAnotherRoundV1, WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { projectWorkflowGoalCriterionV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import { buildImplementReviewFindingsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/implementReviewFindings';
import { ReviewCommentListActionRequestV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { createReviewCommentListPredicate } from '@happier-dev/protocol/reviews/comments/queries';
import { readReviewFindingChecksV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { createSessionMediaScreenshotWriter } from '@/daemon/browser/context/cdp/screenshotMedia';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { createTestWorkflowCoordinator as createWorkflowCoordinator } from './workflowCoordinator.testkit';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { readPluginActionError } from '@happier-dev/protocol/plugins/actions/invocation';
import { projectContributedActionFailure } from '@/plugins/runtime/invocation/actions/contributedActionFailure';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationRunPluginEventTriggerEvidenceV1Schema } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { normalizeGithubAutomationEvent } from '../../../../../packages/plugins/scm-github/src/githubAutomationEvents';
import { TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';
import { GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution';
import { CORPUS_SOURCE_INSTANCES_COLLECTION_ID, CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../../../packages/plugins/triage/src/corpus/collections/ids';
import { toCorpusStoredValue } from '../../../../../packages/plugins/triage/src/corpus/collections/rowCodec';
import { createTestkitCorpusCollections } from '../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { registeredTriageActionHandler } from '../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';
import axios from 'axios';
import { WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 } from '@happier-dev/protocol/workflows/workflowEffectActionIdsV1';
import { createSocketRpcAbortError } from '@happier-dev/sync-client';
import { readArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createKeepingArtifactHome } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { createWorkflowFinalActionReportSettlement } from './workflowStepReports';
import { z } from 'zod';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { encodeBase64, encryptLegacy, encryptWithDataKey } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { createScmBackendRegistry } from '@/scm/registry';
import { createGitBackend } from '../../../../../packages/plugins/scm-git/src/backend';
import { runWithRealGitScmRuntime } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { UpdateSchema } from '@/api/types';
import { invalidateActiveAutomationRun, type ActiveAutomationRun } from '@/daemon/automation/automationRunInvalidation';
import { withTempDir } from '@/testkit/fs/tempDir';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { bindProductAnalyticsReadingV1, ProductAnalyticsReadingInputV1Schema } from '@happier-dev/database-protocol/v1';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { readProductAnalyticsSelection } from '../../../../../packages/plugins/analytics-views/src/viewProductAnalytics';
import { DEEPSEC_PLUGIN } from '../../../../../packages/plugins/review-deepsec/src/manifest';
import type { ReviewEngineListItem } from '@happier-dev/protocol/reviews/reviewEngines';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { readAdmittedWorkflowRunVisibleTeamIdV1 } from '@happier-dev/protocol/workflows/workflowRunVisibilityV1';
import { ProjectAccountRowV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ArtifactJsonUpdateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { readPromptDocInLibrary, updatePromptDocInLibrary } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { registerSessionControlHandlers } from '@/rpc/handlers/sessionControls';
import type { Metadata } from '@/api/types';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { authorizedDispatch, testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, parseExternalActionDaemonDispatchResultV1 } from '@happier-dev/protocol/actions';
import tweetnacl from 'tweetnacl';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { AGENT_TURN_OUTPUT_LIMIT } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { WaitForSessionInputReplyResult } from '@/session/services/sendSessionMessage';
import { readAssistantTurnOutcomeAfterCurrentUserTurn, resultFromAssistantTurnOutcome } from '@happier-dev/session-core/transcript';
import type { CapabilitiesDescribeResponse } from '@happier-dev/protocol/capabilities';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createSessionBoundScmAction } from '@/scm/actions/sessionBoundAction';
import { composeWorkflowRunWorkerUpdateV1 } from '@happier-dev/protocol/workflows/composeWorkflowRunWorkerUpdateV1';
import {
  AccountSettingsSchema, ActionIdSchema, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, buildBackendTargetKeyV2, readBackendTargetRefV2,
  DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1,
  createActionExecutor, type ActionExecutorDeps,
  type ActionExecutorContext, type ActionExecuteResult, type JsonValue, StrictJsonValueSchema, ActionsSettingsV1Schema, type ActionsSettingsV1,

  ReviewCommentV1Schema, type ReviewCommentV1,
  ResolvedRoleV1Schema,
} from '@happier-dev/protocol';
import { ActionDefinitionV1Schema, type ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { InternalTaskPlanCreateAppliedSchema, InternalTaskSnapshotSchema, InternalTaskTransitionInputSchema,
  type InternalTaskStartChoiceV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort, type AccountJsonKvRow } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { PlanOutputV1Schema } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '@happier-dev/plugins-scm-github/manifest';
import { GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1, TRIAGE_READ_ENTRY_DETAIL_ACTION_ID_V1, TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1 } from '../../../../../packages/protocol/src/workflows/workflowEffectActionIdsV1';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ApprovalProfileV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { readSessionInputCausalPermissionAuthorityV1, SessionInputRequestV2Schema, settleSessionInputRequestV2, withSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { projectRequesterActionChoicesV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { REVIEW_COMMENT_PRINCIPAL_HEADER_V1, ReviewCommentActionOutputSchemasV1, ReviewCommentPrincipalHeaderV1Schema, type ReviewCommentPrincipalHeaderV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { openStoredReviewCommentV1, sealReviewCommentSensitiveEnvelopeV1, splitReviewCommentV1, type StoredReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { deriveReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema, ReviewCommentPrepareMutationRequestV1Schema } from '@happier-dev/protocol/reviews/comments/mutation';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { createNativeRunHappierMcpBridge } from '@/agent/runtime/bridges/executionRun/nativeRunHappierMcpBridge';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { prepareRequesterSessionBootstrap, type AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { bindHeldWorkflowRun, type StoredCredentials } from '@/persistence';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { admitAgentNativeMcpPlacementForHost, createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { bindApiSessionSocketMock, createApiSessionSocketStub, createAvailableSessionSpawnMachineSnapshot, respondToExactMachineSessionSpawnRpc } from '@/testkit/backends/apiSessionSocketHarness';
import { SESSION_GOAL_ACTION_IDS_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createCliActionExecutor, createCliActionHost } from '@/session/actions/createCliActionExecutor';
import { readWorkflowRunStorageAfterReconnect, WORKFLOW_RUN_STORAGE_HTTP_PATH } from './workflowRunStorageClient';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { AgentExecutionRunConversationRuntimeV1, AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { openFiniteConversationFixture } from '../../../../../packages/plugin-sdk/src/testing/finiteConversationFixture.js';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import * as daemonControlClient from '@/daemon/controlClient';
import { createWorkflowRunMachineTransport } from './workflowMachineTransport';
import { SESSION_MCP_BEARER_ENV, SESSION_MCP_CONTEXT_FILE_ENV, SessionMcpLocalContextSchema } from '@/mcp/runtime/sessionMcpLocalContext';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { createTestGitScmBackendRegistry } from '@/testkit/scm/gitScmBackendRegistry';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution.js';
import { GITHUB_PLUGIN_ID } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts.js';
import type { ReadPullRequestComparisonPage } from '@/scm/comparisons/readPullRequestComparisonPage';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import type { ReviewVerificationScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { readReviewFindingFixCheckV1, ReviewCommentCreateRequestV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readWorkflowTriggerActionConsent } from '@happier-dev/protocol/actions/executor/workflowTriggerConsent';
import { projectSessionAwarenessV1 } from '@happier-dev/protocol/sessions/awareness/projectV1';
import { readActionCompletionRunObservationV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import {
  getWorkflowStarterExamplesV1, materializeWorkflowAcceptedSnapshotV1,
  normalizePluginWorkflowContributionV1, projectWorkflowPluginSourceV1,
  resolveBuiltinWorkflowDefinitionV1, type WorkflowDefinitionV1, type WorkflowAcceptedAuthorizationV1, type WorkflowStep,
  WorkflowDefinitionV1Schema,
  captureWorkflowDiscussionV1,
  WorkflowTriggerRemoveRequestV1Schema, prepareWorkflowRunStartV1,
} from '@happier-dev/protocol/workflows';
import { WorkflowRuntimeInterruption, workflowInvocationKey, type WorkflowActionExecutor, type WorkflowCoordinatorInvocation, type WorkflowStepExecutor } from './coordinator';
import { bindAutomationWorkflowInputs, resolveAutomationWorkflowOccurrenceSeed, WorkflowInputResolutionError, type WorkflowJsonValue } from './input';
import { createWorkflowSessionStepExecutor, createProductionWorkflowConversationOwner } from './sessionStepExecutor';
import { materializeWorkflowSessionReview } from './reviewSessionStep';
import { enqueueWorkflowSessionInput, type observeWorkflowSessionInputResult } from './stepExecution';
import { buildWorkflowActionContext, createWorkflowActionReplayStartContextReader } from './workflowActionContext';
import { createWorkflowDetachedExecutionRunStepExecutor, createWorkflowStepExecutorDispatcher } from './executionRunStepExecutor';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveWorkflowSessionCreationTag } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { createProductionWorkflowSessionContextReader } from './workflowSessionContext';
import { createWorkflowGoalCheckSettlement, readWorkflowGoalCheckBatchForTrigger } from './workflowGoalChecks';
import type { ReadGoalReviewRound } from '@/session/goalControls/goalReviewCompletion';
import {
  mergeSessionWorkStateMetadataV1, rebaseSessionWorkStateGoalConditionsV1, settleSessionGoalEditV1,
  completeSessionGoalByPersonV1, completeSessionGoalWithReviewsV1, writeSessionGoalConditionFieldsV1,
  writeSessionGoalCheckAnswersV1, type SessionGoalCheckBatchV1,
} from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { readSessionWorkStatePrimaryGoalV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { createCoordinatorWorkspaceResolver, prepareWorkflowAcceptedWorkspaceTarget, verifyWorkflowWorkspaceCurrentness, type WorkflowWorkspaceDescriptor } from './resolveWorkflowWorkspace';
import { AgentProfile } from '@/agent/executionRuns/profiles/agent/AgentProfile';
import { ExecutionRunResultContractV1Schema } from '@happier-dev/protocol/execution/runs/resultContractV1';
import { routeSessionGoalControl } from '@/session/goalControls/sessionGoalControlRouter';
import { projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture, createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { SessionGoalGetResponseV1Schema, SessionGoalSetRequestV1Schema, type SessionGoalSetRequestV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import {
  readSessionWorkStateV1FromMetadata, SessionWorkStateV1Schema, type SessionWorkStateItemV1, type SessionWorkStateV1,
} from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { WORKFLOW_RUN_CANCEL_ACTION_ID_V1, WORKFLOW_RUN_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { workflowExperimentCheckBlocks } from '@happier-dev/protocol/workflows/workflowExperimentV1';
import { createWorkflowTriggerActions, type WorkflowTriggerActionsDependencies } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import type { AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerDetailSchema } from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationSessionLifecycleTriggerSchema, projectAutomationSessionLifecycleStructuralTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { openAutomationTriggerDefinitionStoredEnvelopeV1, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { ScmComparisonCaptureActionInputSchema, ScmComparisonCaptureActionOutputSchema, ScmComparisonCaptureInputSchema, ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { readWorkflowTriggerActorConsentSteps } from '@happier-dev/protocol/actions/executor/workflowTriggerConsent';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { createWorkflowMaterializationHostV1 } from '@happier-dev/protocol/actions/executor/workflowMaterializationHost';
import { bindManagedRunStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { WorkflowInvocationGetResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { projectExperimentRun } from '../../../../ui/sources/sync/domains/workflows/experimentRun';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowFinalResultStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createWorkflowRunUsageAccumulatorV1, WorkflowRunSummaryV1Schema, type WorkflowUsageV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import type { SessionMessageReplyOutcomeV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { DiscussionOpenedMessageV1Schema, DiscussionReadResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DiscussionMessagesQueryV1Schema } from '@happier-dev/protocol/discussions/api';
import historicalReviewAndConvergeV1 from '../../../../../packages/protocol/src/workflows/fixtures/historicalReviewAndConvergeV1.json';
import { REVIEW_ARTIFACT_KIND_V1, ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { projectReviewNeedsYouV1, type ReviewRequestedReviewerV1, type ReviewVerdictV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { reviewReviewerIdsForStartV1, reviewReviewerIdForSelectionV1, type ReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewWalkthroughRequestSchema, type ReviewWalkthroughRequest } from '@happier-dev/protocol/reviews/reviewNarration';
import * as reviewComposition from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { admitAgentStartV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { readWorkflowRunLeafStartRequestV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

import { createProductionWorkflowRunCoordinator } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { accountSettingsParse, FeaturesResponseSchema } from '@happier-dev/protocol';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowsListResponseV1Schema, sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { readTriageActionsForSurface } from '../../../../../packages/plugins/triage/src/actions/actionsCatalog';
import { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../../../../../packages/plugins/triage/src/settings/actions';
import { createTestkitAccountKv } from '../../../../../packages/plugins/triage/src/settings/testkit/accountKv.test-support';

const socket = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: socket.io }));

const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
const engine = buildBackendTargetKeyV2(agentTarget);
const otherAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const otherEngine = buildBackendTargetKeyV2(otherAgentTarget);
const deepSecEngine: ReviewEngineListItem = { value: 'deepsec',
  engineId: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: DEEPSEC_PLUGIN.manifest.id, localId: 'deepsec' } }),
  label: 'DeepSec', enabled: true, capabilities: { structuredNarration: false }, retentionPolicy: 'ephemeral' };
const defaultWorkspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
const workspace = defaultWorkspace;
const credentials = { token: 'native-boundary-fixture', encryption: null };
// Persisted user choices at the Account-settings boundary, not an executor
// bypass or a mocked policy decision. Default confirmation is tested separately.
const allowedCommentActions = ActionsSettingsV1Schema.parse({ v: 1,
  approvalWaivedSurfaces: { 'reviews.comments.transition': ['agent'], 'reviews.comments.setDisposition': ['agent'] } });
const askCommentActions = ActionsSettingsV1Schema.parse({ v: 1,
  actions: { 'reviews.comments.transition': { approvalRequiredSurfaces: ['agent'] },
    'reviews.comments.setDisposition': { approvalRequiredSurfaces: ['agent'] } } });
const allowedPrAction = ActionsSettingsV1Schema.parse({ v: 1,
  approvalWaivedSurfaces: { 'scm.pullRequest.openOrReuse': ['agent'] } });

function builtin(id: string): WorkflowDefinitionV1 {
  const resolved = resolveBuiltinWorkflowDefinitionV1(id);
  if (!resolved) throw new Error(`Missing built-in ${id}`);
  return resolved.definition;
}

function historicalReview(): WorkflowDefinitionV1 {
  return WorkflowDefinitionV1Schema.parse(historicalReviewAndConvergeV1);
}

function engineReviewers(engineIds: readonly string[]) {
  return engineIds.map(engineId => ({ kind: 'engine' as const, engineId }));
}

type AcceptanceOptions = Pick<Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0], 'admission'> & {
  source?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['source'];
  workspaceTarget?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['workspaceTarget'];
  effects?: Partial<Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['effects']>;
  roleOverrides?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['roleOverrides'];
  observeSessionAccess?: () => boolean;
  authorization?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['authorization'];
  authenticatedStarterV1?: NonNullable<Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['origin']>['authenticatedStarterV1'];
  contributedActions?: readonly ActionDefinitionV1[];
};
async function accepted(definition: WorkflowDefinitionV1, evidence: Record<string, WorkflowJsonValue> = {}, origin = true, discussion = false,
  options?: AcceptanceOptions) {
  const inputs = bindAutomationWorkflowInputs({ definition, evidence });
  const result = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
    source: options?.source ?? { kind: 'inline' }, inputs, machineId: workspace.machineId, executionTarget: { kind: 'session' },
    workspaceTarget: options?.workspaceTarget ?? { project: workspace }, origin: { kind: 'direct', ...(origin && !discussion ? { originSessionId: 'origin' } : {}),
      ...(options?.authenticatedStarterV1 ? { authenticatedStarterV1: options.authenticatedStarterV1 } : {}),
      ...(discussion ? { discussion: { discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'question', throughSeq: 2 } } : {}) },
    authorization: options?.authorization ?? { principal: { kind: 'host' } },
  }, roleSelection: { defaultEngine: { agentTargetKey: engine }, availableAgentTargetKeys: [engine, otherEngine] },
  roleOverrides: options?.roleOverrides, admission: options?.admission ?? { kind: 'user' }, effects: {
    resolveSessionTarget: async (value) => {
      const address = typeof value === 'string' ? { serverId: 'home', sessionId: value } : value;
      return (options?.observeSessionAccess?.() ?? true) && address && typeof address === 'object' && !Array.isArray(address)
        && address.serverId === 'home' && typeof address.sessionId === 'string'
        ? { address: { serverId: address.serverId, sessionId: address.sessionId }, machineId: workspace.machineId } : null;
    }, // authorized Session metadata/transport boundary
    resolveTargetAvailability: async () => true, // native installed-engine inventory boundary
    readActionContract: async (id) => {
      const parsed = ActionIdSchema.safeParse(id);
      if (!parsed.success) {
        const definition = options?.contributedActions?.find(action => action.id === id);
        return definition ? freezeWorkflowActionContractV1(definition) : null;
      }
      const spec = getActionSpec(parsed.data);
      return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(spec));
    },
    ...options?.effects,
  } });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.snapshot;
}

type NativeRun = { localInputId: string; value: JsonValue; intent: string; failed?: boolean };
type Fixtures = {
  settleFinalActionReport?: Parameters<typeof createWorkflowCoordinator>[0]['settleFinalActionReport'];
  machineMaterialization?: ReturnType<typeof createWorkflowMaterializationHostV1>;
  readWorkflowManagedDefaults?: import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1').WorkflowMaterializationEffectsV1['readScheduledRoleManagedDefaults'];
  observeSessionStart?: (params: Parameters<WorkflowStepExecutor>[0]) => void;
  beforeInvocationCommit?: (fact: Parameters<ReturnType<typeof createInMemoryWorkflowCoordinatorStore>['commitFact']>[0]) => void;
  beforeGoalCheckPublish?: (batch: SessionGoalCheckBatchV1) => void | Promise<void>;
  /** Home's Reviews: outside this recipe, and read with their real owner in the Server's Review tests. */
  readGoalReviewRound?: ReadGoalReviewRound;
  goalCheckTrigger?: Readonly<{
    firing: Parameters<typeof readWorkflowGoalCheckBatchForTrigger>[1];
    read: Parameters<typeof readWorkflowGoalCheckBatchForTrigger>[2];
  }>;
  onInvocationCommitted?: (row: ReturnType<ReturnType<typeof createInMemoryWorkflowCoordinatorStore>['list']>[number]) => void;
  workSessionId?: string;
  observeWorkerWorkspace?: (workspace: WorkflowWorkspaceDescriptor,
    base: ActionExecutorContext['sessionStartBaseProvenance']) => void;
  readRunControl?: () => Promise<'running' | 'cancel_requested'>;
  emptyReviewComparison?: boolean;
  readPullRequestComparisonPage?: ReadPullRequestComparisonPage;
  realReviewComparison?: boolean;
  sourceMetadata?: import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1').SessionOwnerMetadataV1['work'];
  readReviewManagedDefaults?: () => Promise<import('@happier-dev/protocol/teams/managedDefaults').ManagedSessionDefaultsContext>;
  observeReviewComparison?: (input: z.infer<typeof ScmComparisonCaptureInputSchema>, context: ActionExecutorContext) => void;
  reviewCreateFailure?: ActionExecuteFailure;
  onReviewCreated?: () => void;
  workDepthLimit?: number;
  attachPullRequest?: Parameters<typeof createSessionBoundScmAction>[1]['invokeSessionPullRequestBinding'];
  reviewCounts?: { total: number; needsDecision: number } | (() => { total: number; needsDecision: number });
  reviewRequests?: readonly ReviewRequestedReviewerV1[];
  reviewVerdicts?: readonly ReviewVerdictV1[];
  serverId?: string;
  happierGoal?: boolean;
  completeGoalUnavailable?: boolean;
  prepareNativeGoalOwner?: () => Promise<void>;
  nativeGoal?: { kind: 'claude' | 'codex'; opens: boolean; clearFails?: true };
  checks?: readonly JsonValue[];
  rawAgentOutput?: (value: JsonValue) => string;
  agentResult?: JsonValue;
  triggeringPendingRequest?: NonNullable<import('@happier-dev/protocol/sessions/control/contract').SessionStatusResult['pendingRequests']>[number];
  sessionUserActionAnswer?: ActionExecutorDeps['sessionUserActionAnswer'];
  opinion?: 'agree' | 'disagree' | 'uncertain';
  opinionConditionAnswers?: JsonValue;
  recentSessionTurn?: string;
  onWorkflowRunRead?: (actionRequestId: string | null | undefined) => void;
  sessionContext?: ReturnType<typeof createProductionWorkflowSessionContextReader>;
  goalConditions?: SessionGoalSetRequestV1['conditions'];
  usage?: number; budget?: number;
  session?: (id: string, input: Parameters<WorkflowStepExecutor>[0]['input'], step: Parameters<WorkflowStepExecutor>[0]) => JsonValue | Promise<JsonValue>;
  reply?: (sessionId: string, stepId: string) => SessionMessageReplyOutcomeV1 | undefined;
  sessionInputResult?: (sessionId: string, localId: string) => Promise<Extract<WaitForSessionInputReplyResult, { ok: true }>['result']>;
  discussionRead?: NonNullable<ActionExecutorDeps['discussionAction']>;
  appShellAction?: ActionExecutorDeps['appShellAction'];
  sessionList?: ActionExecutorDeps['sessionList'];
  sessionActivityGet?: ActionExecutorDeps['sessionActivityGet'];
  reviewerFailureCode?: string;
  reviewerUsage?: WorkflowUsageV1;
  reviewerProvisioningRefusal?: 'retained' | 'first';
  messageRefusal?: string;
  reviewerStartRefusal?: 'agent_isolation_unavailable';
  detachedReviewerStartFailure?: ActionExecuteFailure;
  readExecutionProtocol?: ActionExecutorDeps['executionRunCheckProtocolV2'];
  reviewCatalogRefusal?: boolean;
  reviewPartial?: boolean;
  reviewLaunchFailureAgentId?: string;
  /** The narrating Run is a native boundary; its request and place in the Workflow are real. */
  startWalkthrough?: (request: ReviewWalkthroughRequest) => unknown;
  requireReviewWorkflowReadProof?: boolean;
  comments?: () => readonly ReviewCommentV1[];
  useReviewCommentListFilters?: boolean;
  scmHead?: () => string;
  scmComparison?: (input: ReturnType<typeof ScmComparisonCaptureActionInputSchema.parse>) => Promise<ReturnType<typeof ScmComparisonCaptureActionOutputSchema.parse>>;
  panelCommentIds?: readonly string[];
  judgeVerdicts?: JsonValue[];
  commentWrite?: (actionId: string, input: unknown, principal?: ReviewCommentPrincipalHeaderV1 | null) => Promise<unknown>;
  actionsSettings?: ActionsSettingsV1;
  approvalsCreate?: ActionExecutorDeps['approvalsCreate'];
  readApprovalProfile?: ActionExecutorDeps['readApprovalProfile'];
  approvalsGet?: ActionExecutorDeps['approvalsGet'];
  approvalsUpdate?: ActionExecutorDeps['approvalsUpdate'];
  observeApproval?: WorkflowActionExecutor['observeApproval'];
  workflowAction?: ActionExecutorDeps['workflowAction'];
  readWorkflowAction?: NonNullable<ActionExecutorDeps['workflowAction']>;
  deploymentAction?: ActionExecutorDeps['deploymentAction'];
  homeDomainAction?: ActionExecutorDeps['homeDomainAction'];
  internalTaskAction?: ActionExecutorDeps['internalTaskAction'];
  sessionTranscriptGet?: ActionExecutorDeps['sessionTranscriptGet'];
  originalCommittedRevision?: string;
  noDefaultAgent?: boolean;
  workspaceScm?: Parameters<typeof createCoordinatorWorkspaceResolver>[0]['scm'];
  homeReadConnection?: HomeReadConnection;
  beforeWorkflowStorage?: (operation: Parameters<Parameters<typeof createWorkflowAccountRunActionOwner>[0]['storage']['execute']>[0]) => void;
  readPluginWorkflows?: Parameters<typeof createWorkflowAccountRunActionOwner>[0]['readPluginWorkflows'];
  contributedActions?: readonly ActionDefinitionV1[];
  invokeContributedAction?: ActionExecutorDeps['invokeContributedAction'];
  machineCommandRun?: ActionExecutorDeps['machineCommandRun'];
  bypassCommandApprovals?: boolean;
  prepareWorkspace?: Parameters<typeof createWorkflowAccountRunActionOwner>[0]['prepareWorkspace'];
  reviewSessionAccess?: (observation: number) => boolean;
  freshSessionId?: string | (() => string);
  readTryItView?: Parameters<typeof materializeWorkflowSessionReview>[0]['readTryItView'];
  sessionInputEnqueue?: typeof enqueueWorkflowSessionInput;
  observeSessionInput?: typeof observeWorkflowSessionInputResult;
  originSessionInput?: Parameters<typeof createWorkflowSessionStepExecutor>[0]['originSessionInput'];
  onFreshSessionStart?: (launch: unknown) => void;
  onFreshSessionCreated?: (sessionId: string, creationKey: string, modelId: string | undefined) => void;
  machineAdmission?: ActionExecutorContext['machineAdmission'];
  workflowRunAccess?: (runId: string) => 'owner' | 'view';
  useWorkflowActionIngress?: true;
  accountId?: string;
  actionAutomations?: ActionExecutorDeps['actionAutomations'];
  nativeDetachedRuns?: Pick<ActionExecutorDeps, 'executionRunStart' | 'executionRunGet'>;
  observeNativeRun?: NonNullable<Parameters<typeof createWorkflowCoordinator>[0]['action']>['observeRun'];
  projectDirectory?: string;
  additionalEngine?: string;
  admitNativeRun?: NonNullable<ActionExecutorDeps['executionRunStart']>;
  deepSecEngine?: ReviewEngineListItem;
  savedDefinition?: Parameters<typeof createWorkflowAccountRunActionOwner>[0]['definitions']['get'];
  requesterWorkAttributionV1?: ActionExecutorContext['requesterWorkAttributionV1'];
  createReviewPermissionRequestStore?: (invocationKey: string) => unknown;
  observeNativeStart?: (
    ...args: [...Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>, runId: string]
  ) => Promise<void>;
};

/** Only native execution/session transports and persistent network reads are faked.
 * Admission, role selection, reference binding, both leaf adapters, Action
 * preparation/completion, loop bookkeeping and result decoding remain real. */
function harness(fixtures: Fixtures = {}) {
  const accountId = fixtures.accountId ?? 'account';
  const serverId = fixtures.serverId ?? 'home';
  const workspace = fixtures.projectDirectory
    ? { ...defaultWorkspace, directory: fixtures.projectDirectory, checkoutRootPath: fixtures.projectDirectory }
    : defaultWorkspace;
  // Artifact storage and the admitted Home aggregate read are boundaries. The
  // real Review record port owns start, coverage projection and settlement.
  const reviewRecords = createInMemoryReviewRecordPortV1({
    beforeCreate: () => {
      if (fixtures.reviewCreateFailure) throw createActionExecuteFailureError(fixtures.reviewCreateFailure);
    },
    afterCreate: fixtures.onReviewCreated,
  });
  const aggregateReads: string[] = [];
  let store = createInMemoryWorkflowCoordinatorStore();
  const snapshots = new Map<string, string>();
  const retainSnapshot = (runId: string, snapshot: Awaited<ReturnType<typeof accepted>>) => snapshots.set(runId,
    serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: snapshot })));
  const openRetainedSnapshot = (runId: string) => {
    const retained = snapshots.get(runId);
    if (!retained) throw new Error('Missing admitted Workflow');
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(retained) });
    if (opened.kind !== 'available') throw new Error('Admitted Workflow unavailable');
    return opened.content;
  };
  const keyCensus = (runId: string) => WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: accountId, visibleTeamId: null,
    encryptionMode: 'plain', access: fixtures.workflowRunAccess?.(runId) ?? 'owner', ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] });
  const managedCreations = new Map<string, string>();
  // The in-memory coordinator rows have no place for a running step's published value.
  const provisionalResults = new Map<string, WorkflowJsonValue>();
  const readStoredRow = async (recordId: string) => {
    const row = await store.readInvocationBindingRow(recordId);
    const provisionalResult = provisionalResults.get(recordId);
    return row && provisionalResult !== undefined && row.index.lifecycle === 'running'
      ? { ...row, progress: { ...row.progress, provisionalResult } } : row;
  };
  const progressBinding = (index: Readonly<{ id: string; runId: string; sequence: string; parentRecordId: string | null; memberOrdinal: string; attempt: string }>) => ({
    v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId: index.runId, recordId: index.id, sequence: index.sequence,
    parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt });
  const terminalWorkflows = new Map<string, Awaited<ReturnType<ReturnType<typeof createWorkflowCoordinator>['run']>>>();
  const activeRuns = new Map<string, ActiveAutomationRun>();
  const runSummary = (runId: string) => WorkflowRunSummaryV1Schema.parse({ id: runId, sourceArtifactId: null, ownerAccountId: accountId, visibleTeamId: null,
    attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
    origin: { kind: 'direct' }, state: store.list().some(row => row.runId === runId && row.lifecycle === 'waiting_for_approval')
      ? 'paused' : terminalWorkflows.get(runId)?.state ?? 'running', revision: 1, machineId: managedCreations.has(runId) ? openRetainedSnapshot(runId).machineId : workspace.machineId,
    workflowCustodyState: 'pending', originDeliveryAckRevision: null,
    availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  type RunStorage = Parameters<typeof createWorkflowAccountRunActionOwner>[0]['storage'];
  const executeHomeStorage: RunStorage['execute'] = async operation => {
      fixtures.beforeWorkflowStorage?.(operation);
      if (operation.operation === 'admit') {
        snapshots.set(String(operation.runId), String(operation.acceptedEnvelope));
        const managed = WorkflowRunStartRequestV1Schema.shape.managedCreation.parse(operation.managedCreation);
        if (managed) managedCreations.set(String(operation.runId), managed.managedId);
        return { kind: 'created', run: runSummary(String(operation.runId)) };
      }
      if (operation.operation === 'cancel') {
        const runId = String(operation.runId);
        const run = runSummary(runId);
        const claim = activeRuns.get(runId);
        if (!claim || operation.expectedRevision !== run.revision) {
          throw Object.assign(new Error('currentness_conflict'), { code: 'currentness_conflict' });
        }
        // Home storage boundary delivers the targeted wake to the actual worker invalidation owner.
        const machineId = workspace.machineId;
        invalidateActiveAutomationRun({ active: claim, machineId, update: UpdateSchema.parse({
          id: 'stop-wake', seq: 2, createdAt: 1,
          body: { t: 'automation-run-updated', runId, automationId: null, state: 'running', machineId,
            targetMachineId: machineId, attempt: claim.attempt, scheduledAt: 1, updatedAt: 1, workflowControl: 'cancel_requested' },
        }) });
        return { run, intent: 'cancel_requested' };
      }
      if (operation.operation === 'invocations.list') {
        const rows = await Promise.all(store.list().filter(row => row.runId === operation.runId
          && (!Array.isArray(operation.lifecycles) || operation.lifecycles.includes(row.lifecycle)))
          .map(row => store.readInvocationBindingRow(row.recordId)));
        const root = await store.readInvocationBindingRow(workflowInvocationKey({ runId: operation.runId, blockId: '$root', scope: [], attempt: 0 }));
        if (root && !rows.some(row => row?.index.id === root.index.id)) rows.unshift(root);
        const parentRecordIds = Array.isArray(operation.parentRecordIds) ? new Set(operation.parentRecordIds.map(String)) : undefined;
        // The storage selection contract: one exact record, one parent's members, one member slot or a batch of parents.
        const selected = rows.flatMap(row => row && (operation.invocationId === undefined || row.index.id === operation.invocationId)
          && (operation.parentRecordId === undefined || row.index.parentRecordId === operation.parentRecordId)
          && (operation.memberOrdinal === undefined || row.index.memberOrdinal === operation.memberOrdinal)
          && (!parentRecordIds || row.index.parentRecordId !== null && parentRecordIds.has(row.index.parentRecordId)) ? [row] : []);
        return { invocations: selected.map(row => row.index), parentRevision: 1,
          ...(operation.progressEnvelopes === true ? { keyCensus: keyCensus(operation.runId), progressEnvelopesByInvocationId: Object.fromEntries(selected.map(row => [
            row.index.id, serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
              binding: { v: 1, purpose: 'invocation_progress', accountId, runId: row.index.runId,
                recordId: row.index.id, sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
                memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt }, progress: row.progress })),
          ])) } : {}) };
      }
      if (operation.operation === 'invocations.get') {
        const row = await readStoredRow(String(operation.invocationId));
        if (!row || row.index.runId !== operation.runId) throw new Error('unexpected_invocation_read');
        return { invocation: { index: row.index, parentRevision: 1,
          contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
            binding: progressBinding(row.index), progress: row.progress })) } };
      }
      if (operation.operation === 'invocations.publish_draft') {
        const record = store.list().find(row => row.recordId === operation.invocationId && row.runId === operation.runId);
        if (!record || record.lifecycle !== 'running' || record.contentRevision !== operation.expectedContentRevision) {
          throw Object.assign(new Error('currentness_conflict'), { code: 'currentness_conflict' });
        }
        const row = (await readStoredRow(record.recordId))!;
        const contentEnvelope = String(operation.contentEnvelope);
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: progressBinding(row.index),
          envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope) });
        if (opened.kind !== 'available' || opened.content.provisionalResult === undefined) throw new Error('Missing published value');
        await store.commitFact({ key: record.key, lifecycle: 'running' });
        provisionalResults.set(record.recordId, opened.content.provisionalResult);
        return { invocation: { index: (await readStoredRow(record.recordId))!.index, contentEnvelope }, parentRevision: 1 };
      }
      const retained = snapshots.get(String(operation.runId));
      if (operation.operation === 'get' && !retained && operation.prepareAdmission) {
        return { run: null, keyCensus: keyCensus(String(operation.runId)) };
      }
      if (operation.operation === 'get' && !retained) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      if (operation.operation !== 'get' || !retained) throw new Error('unexpected_run_read');
      const runId = String(operation.runId);
      const finalResult = terminalWorkflows.get(runId)?.finalResult;
      return { run: runSummary(runId),
        acceptedEnvelope: retained,
        managedCreationId: managedCreations.get(runId) ?? null,
        checkpointEnvelope: null,
        resultEnvelope: finalResult ? serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId, runId }, finalResult,
        })) : null,
        keyCensus: keyCensus(runId) };
    };
  const runStorage: RunStorage = { execute: (operation, options) =>
    readWorkflowRunStorageAfterReconnect(fixtures.homeReadConnection, options?.signal, operation,
      () => executeHomeStorage(operation, options)) };
  const readReplayContext = createWorkflowActionReplayStartContextReader(
    createWorkflowActionAdmissionReader({ nativeAccountId: accountId, storage: runStorage,
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    }),
    async execution => context(execution),
  );
  const runOwner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
    prepareWorkspace: fixtures.prepareWorkspace ?? (async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: { ...projectTarget, checkoutRootPath: projectTarget.directory } } })),
    randomBytes: () => { throw new Error('plain_account_needs_no_keys'); },
    definitions: { get: fixtures.savedDefinition ?? (async () => { throw new Error('unexpected_definition_read'); }) },
    resolveRunReportPolicy: async () => ({ preset: 'important' }),
    readPluginWorkflows: fixtures.readPluginWorkflows,
    resolveMaterializationContext: async (_args, target) => ({
      roleSelection: fixtures.noDefaultAgent ? {} : { defaultEngine: { agentTargetKey: engine },
        availableAgentTargetKeys: [engine, otherEngine, ...(fixtures.additionalEngine ? [fixtures.additionalEngine] : [])] },
      effects: {
        readScheduledRoleManagedDefaults: fixtures.readWorkflowManagedDefaults,
        resolveTargetAvailability: fixtures.machineMaterialization
          ? (await fixtures.machineMaterialization(target)).effects.resolveTargetAvailability : async () => true,
        resolveSessionTarget: async value => value && typeof value === 'object'
          && 'serverId' in value && value.serverId === serverId
          && 'sessionId' in value && typeof value.sessionId === 'string'
          ? { address: { serverId: value.serverId, sessionId: value.sessionId }, machineId: workspace.machineId } : null,
        readActionContract: async id => {
          const parsed = ActionIdSchema.safeParse(id);
          if (parsed.success) return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(parsed.data)));
          const action = fixtures.contributedActions?.find(definition => definition.id === id);
          return action ? freezeWorkflowActionContractV1(action) : null;
        },
      },
    }),
    storage: runStorage,
  });
  const unexpectedDefinitionAccess = async (): Promise<never> => { throw new Error('Unexpected Workflow definition access'); };
  const workflowActionIngress = fixtures.useWorkflowActionIngress && createWorkflowActionExecutor({
    isWorkflowFeatureEnabled: () => true,
    runs: runOwner,
    definitions: createWorkflowDefinitionActions({
      artifactStore: { list: unexpectedDefinitionAccess, read: unexpectedDefinitionAccess,
        create: unexpectedDefinitionAccess, update: unexpectedDefinitionAccess, delete: unexpectedDefinitionAccess },
      encodeListCursor: row => row.artifactId,
      assertDefinitionWriteAllowed: unexpectedDefinitionAccess,
    }),
  });

  const events: string[] = [];
  const nativeRuns = new Map<string, NativeRun>();
  const launches: { sessionId: string | null | undefined; request: Record<string, unknown>;
    options?: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2] }[] = [];
  const notifications: unknown[] = [];
  const goals: unknown[] = [];
  let goalReceiptWrites = 0;
  let goalMetadata: Record<string, unknown> = { machineId: 'machine', path: '/repo',
    runtimeDescriptorV1: { v: 1, agentId: 'custom-acp', agent: { definitionId: 'configured-test' } },
    acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId: 'configured-test', title: 'Configured Agent' } };
  const readReviewRound: ReadGoalReviewRound = fixtures.readGoalReviewRound
    ?? (async address => ({ address, admitted: false, reason: 'review_not_found' }));
  let goalRuntimeOpened = false;
  const nativeGoalCalls: string[] = [];
  const nativeCompletion = { status: 'unsupported', ok: false, error: 'claude_goal_mutation_unsupported',
    errorCode: 'claude_goal_mutation_unsupported' };
  const nativeGoalRpc = new RpcHandlerManager({ scopePrefix: 'origin', encryptionMode: 'plain', logger: () => {} });
  const mergeNative = (status: 'active' | 'complete' | null) => {
    const workState = readSessionWorkStateV1FromMetadata(goalMetadata);
    const goal = readSessionWorkStatePrimaryGoalV1(workState);
    if (!workState || !goal) throw new Error('Missing native Goal');
    const now = Date.now();
    goalMetadata = mergeSessionWorkStateMetadataV1({ metadata: goalMetadata,
      nextOwned: { ...workState, updatedAt: now,
        items: status ? [{ ...goal, status, updatedAt: now, ...(status === 'complete' ? { completedAt: now } : {}) }] : [] },
      ownedItemIds: [goal.id],
    });
  };
  if (fixtures.nativeGoal) registerSessionControlHandlers(nativeGoalRpc, {
    getSessionMetadata: () => goalMetadata as Metadata,
    goalConditionWriter: {
      canWriteOwnerMetadata: () => true,
      canWriteGoalConditions: () => true,
      updateGoalConditions: async request => {
        const saved = 'metReviewConditionIds' in request
          ? completeSessionGoalWithReviewsV1(goalMetadata, request.expectedRevision, request.metReviewConditionIds, Date.now())
          : 'completeByPerson' in request
            ? completeSessionGoalByPersonV1(goalMetadata, request.expectedRevision, Date.now())
            : writeSessionGoalConditionFieldsV1(goalMetadata, request, Date.now());
        if (!saved.ok) return saved;
        goalMetadata = saved.metadata;
        return { workState: saved.workState };
      },
    },
    sessionRuntimeControls: {
      prepareNativeGoalOwner: fixtures.prepareNativeGoalOwner,
      refreshGoal: async () => {},
      setGoal: async (_objective, options) => {
        const errorCode = options?.checkCurrentGoal?.();
        if (errorCode) return { ok: false, error: errorCode, errorCode };
        nativeGoalCalls.push('set');
        if (fixtures.nativeGoal?.kind === 'claude') return nativeCompletion;
        mergeNative('complete');
      },
      clearGoal: async options => {
        expect(options).toMatchObject({ keepsFinishedGoal: expect.objectContaining({
          id: readSessionWorkStatePrimaryGoalV1(readSessionWorkStateV1FromMetadata(goalMetadata))?.id,
        }) });
        nativeGoalCalls.push('clear');
        if (fixtures.nativeGoal?.clearFails) return { ok: false, errorCode: 'native_clear_failed', error: 'native_clear_failed' };
        if (!options?.keepsFinishedGoal) mergeNative(null);
      },
    },
  });
  const goalControl = async (
    operation: 'get' | 'set',
    request?: SessionGoalSetRequestV1,
    executionAuthority: ActionExecutorContext['authority'] = 'present_user',
    actionContext?: ActionExecutorContext,
  ) => {
    const guardedCompletion = request?.status === 'complete'
      && readSessionWorkStateV1FromMetadata(goalMetadata)?.items.some(item => item.kind === 'goal' && item.conditions?.length);
    const writesConditionMetadata = !!request?.conditionAnswer || (request?.conditions !== undefined && request.objective === undefined);
    const usesMetadataCas = guardedCompletion || writesConditionMetadata;
    const get = usesMetadataCas ? vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (!url.endsWith('/v1/account/encryption/currentness')) throw new Error(`Unexpected Goal read: ${url}`);
      return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 1 } };
    }) : undefined;
    const patch = usesMetadataCas ? vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
      if (!url.endsWith('/v2/sessions/origin') || (body.mode !== 'owner_migration' && body.mode !== 'owner')) {
        throw new Error(`Unexpected Goal update: ${url}`);
      }
      const tuple = body.mode === 'owner_migration' ? body.target : body;
      expect(tuple.ownerMetadata.t).toBe('plain');
      goalMetadata = projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: JSON.parse(tuple.sharedMetadata.ciphertext), ownerMetadata: tuple.ownerMetadata.v,
      });
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: 2 }, agentState: { version: 1 } } };
    }) : undefined;
    try {
      return await routeSessionGoalControl({
        token: credentials.token, credentials, sessionId: 'origin',
        rawSession: createSessionRecordFixture({ id: 'origin', active: goalRuntimeOpened, machineId: 'machine', path: '/repo',
          encryptionMode: 'plain', metadata: JSON.stringify(goalMetadata), metadataVersion: 1 }),
        metadata: goalMetadata, currentMachineId: 'machine', operation, executionAuthority,
        ...(request ? { request, readReviewRound } : {}),
        ...(request?.conditionAnswer ? { conditionAnswerAccountId: 'person' } : {}),
        ...(fixtures.nativeGoal ? { resolveAdapter: async () => ({
          getGoal: async () => ({ nativeGoalOwner: true, workState: readSessionWorkStateV1FromMetadata(goalMetadata) }),
          setGoal: async () => { nativeGoalCalls.push('set'); return nativeCompletion; },
        }) } : {}),
        callLiveSessionRpc: async () => {
          if (!goalRuntimeOpened) throw new Error('inactive Session has no RPC');
          const method = operation === 'get' ? SESSION_RPC_METHODS.SESSION_GOAL_GET
            : request?.expectedRevision !== undefined ? SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT
              : SESSION_RPC_METHODS.SESSION_GOAL_SET;
          return await nativeGoalRpc.invokeLocal(method, request ?? {}, {
            verifiedPeerAuthority: executionAuthority === 'present_user' ? 'present_user' : 'account_automation',
            ...(actionContext?.actionCaller?.kind === 'session' ? { localActionContext: actionContext } : {}),
          });
        },
        stageWorkStateMutation: async ({ op }) => {
          if (op.kind === 'set' && op.goalEdit) {
            const candidate = SessionWorkStateV1Schema.parse(op.value);
            const settled = settleSessionGoalEditV1(goalMetadata, op.goalEdit,
              (current, edit) => rebaseSessionWorkStateGoalConditionsV1(candidate, current, { edit }));
            goalMetadata = settled.metadata;
            return settled.result;
          }
          goalMetadata = { ...goalMetadata, sessionWorkStateV1: op.kind === 'set' ? op.value : null };
        },
      });
    } finally { get?.mockRestore(); patch?.mockRestore(); }
  };
  const removedTriggers: unknown[] = [];
  const reviewReads: string[] = [];
  const reviewInventoryReads: Parameters<NonNullable<ActionExecutorDeps['reviewEnginesList']>>[0][] = [];
  const commentReads: { actionId: string; commentId?: string }[] = [];
  const sessionTargets: string[] = [];
  const scmRequests: unknown[] = [];
  const openPullRequest = createSessionBoundScmAction({ token: credentials.token, credentials }, {
    callMachineAction: async ({ method, request }) => {
      expect(method).toBe(RPC_METHODS.SCM_PULL_REQUEST_OPEN_OR_REUSE);
      scmRequests.push(request);
      events.push('open-pr');
      return { success: true, result: 'created', nextAction: { kind: 'none' }, pullRequest: {
        number: 1, title: 'PR', url: 'https://example.test/pr/1', state: 'open',
        provider: { id: 'fixture', kind: 'github', displayName: 'Fixture', baseUrl: 'https://example.test', nameWithOwner: 'acme/repo' },
        baseBranch: 'main', headBranch: 'feature',
      } };
    },
    isMachineActionServerScopeCurrent: async () => true,
    invokeSessionPullRequestBinding: fixtures.attachPullRequest ?? (async () => { throw new Error('Unexpected PR attachment'); }),
    normalizeStringValue: value => typeof value === 'string' && value.trim() ? value.trim() : null,
    readCurrentMachineControlIdentity: async () => { throw new Error('PR uses the bound Machine'); },
    readTransportSessionOwnerMetadata: () => { throw new Error('PR uses the bound workspace'); },
    resolveServerRequestHeaders: () => null,
    resolveTransportForSession: async () => { throw new Error('PR uses the bound workspace'); },
  });
  let checkIndex = 0;
  let sessionStep: Parameters<WorkflowStepExecutor>[0] | undefined;
  const sessionSteps = new Map<string, Parameters<WorkflowStepExecutor>[0]>();
  const sessionInputs: { sessionId: string; stepId: string; text: string }[] = [];
  const pendingVerification = new Map<string, ReviewVerificationScopeV1>();
  const sentMessages: { sessionId: string; message: string }[] = [];
  /** The permission each message asks of the Session it is sent to. */
  const sentPermissions: unknown[] = [];
  let enqueueIndex = 0;
  let sessionAccessObservations = 0;
  const listContributedActionDefinitions = () => fixtures.contributedActions ?? [];
  const nativeDeps: Partial<ActionExecutorDeps> = {
    reviewRecords: () => reviewRecords,
    readReviewManagedDefaults: fixtures.readReviewManagedDefaults,
    ...(fixtures.actionAutomations ? { actionAutomations: fixtures.actionAutomations } : fixtures.deepSecEngine ? { actionAutomations: {
      select: async () => ({ status: 'ready' as const, subjects: [], before: [], after: [] }),
      settle: async () => {},
    } } : {}),
    ...(fixtures.deploymentAction ? { deploymentAction: fixtures.deploymentAction,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(fixtures.deploymentAction) } : {}),
    internalTaskAction: fixtures.internalTaskAction,
    appShellAction: fixtures.appShellAction,
    sessionList: fixtures.sessionList,
    sessionActivityGet: fixtures.sessionActivityGet,
    ...(fixtures.machineCommandRun ? { machineCommandRun: fixtures.machineCommandRun } : {}),
    sessionTranscriptGet: fixtures.sessionTranscriptGet,
    ...(fixtures.invokeContributedAction ? {
      listContributedActionDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listContributedActionDefinitions),
      invokeContributedAction: fixtures.invokeContributedAction,
    } : {}),
    ...(fixtures.approvalsCreate ? { approvalsCreate: fixtures.approvalsCreate } : {}),
    ...(fixtures.readApprovalProfile ? { readApprovalProfile: fixtures.readApprovalProfile } : {}),
    ...(fixtures.approvalsGet ? { approvalsGet: fixtures.approvalsGet } : {}),
    ...(fixtures.approvalsUpdate ? { approvalsUpdate: fixtures.approvalsUpdate,
      isApprovalExecutionOriginCurrent: async () => true, resolveAgentStartContext: readReplayContext } : {}),
    ...(fixtures.homeDomainAction ? { homeDomainAction: fixtures.homeDomainAction } : {}),
    ...(fixtures.reviewCounts ? {
      homeDomainAction: async ({ actionId, input }: Parameters<NonNullable<ActionExecutorDeps['homeDomainAction']>>[0]) => {
        if (actionId !== 'review.get') throw new Error('Unexpected Home aggregate Action');
        const reviewId = String((input as { reviewId: string }).reviewId);
        const metadata = reviewRecords.readMetadata(reviewId);
        if (!metadata) throw new Error('Review not admitted');
        const counts = typeof fixtures.reviewCounts === 'function' ? fixtures.reviewCounts() : fixtures.reviewCounts!;
        aggregateReads.push(reviewId);
        return { review: { ...metadata, reviewId, createdAt: 1, updatedAt: 2, counts },
          human: { reviewId, roundOrdinal: metadata.currentRoundOrdinal, requests: fixtures.reviewRequests ?? [], verdicts: fixtures.reviewVerdicts ?? [],
            needsYou: projectReviewNeedsYouV1({ reviewId, roundOrdinal: metadata.currentRoundOrdinal,
              actorAccountId: accountId, canRead: true, canDecide: true,
              pendingDecisionCount: counts.needsDecision,
              // This transport fixture resolves the Account principal as the human service does.
              requests: (fixtures.reviewRequests ?? []).map(request => ({ roundOrdinal: request.roundOrdinal, required: request.required,
                eligibleAccountIds: request.principal.kind === 'account' ? [request.principal.accountId] : [] })),
              verdicts: fixtures.reviewVerdicts ?? [] }) } };
      },
    } : {}),
    ...(fixtures.discussionRead ? { discussionAction: fixtures.discussionRead } : {}),
    resolveSessionReference: async ({ sessionId }) => sessionId
      ? { kind: 'unique', address: { serverId, sessionId } } : { kind: 'none' },
    readActionsSettings: () => fixtures.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1 }),
    executionRunCheckProtocolV2: fixtures.readExecutionProtocol ?? (async () => ({ ok: true })),
    executionRunStart: async (sessionId, request, options) => {
      if (request.intent === 'review' && fixtures.detachedReviewerStartFailure) {
        expect(sessionId).toBeNull();
        return fixtures.detachedReviewerStartFailure;
      }
      if (request.intent === 'review' && fixtures.reviewerStartRefusal) {
        return { ok: false, code: fixtures.reviewerStartRefusal,
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
      }
      if (request.intent === 'review' && fixtures.reviewLaunchFailureAgentId
        && areSameAgentRoutingIdentity(readBackendTargetRefV2(request.backendTarget).backendId, fixtures.reviewLaunchFailureAgentId)) {
        // The native start boundary returns a typed pre-creation refusal;
        // arbitrary thrown error codes are intentionally normalized upstream.
        return { ok: false, code: 'execution_run_target_unavailable',
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
      }
      let runId = `native-${launches.length}`;
      launches.push({ sessionId, request, ...(options ? { options } : {}) });
      if (fixtures.nativeDetachedRuns?.executionRunStart && (fixtures.deepSecEngine
        ? request.intent === 'review' && buildBackendTargetKeyV2(request.backendTarget) === fixtures.deepSecEngine.engineId
        : sessionId === null)) {
        return await fixtures.nativeDetachedRuns.executionRunStart(sessionId, request, options);
      }
      if (fixtures.admitNativeRun) {
        const admitted = await fixtures.admitNativeRun(sessionId, request, options);
        if (!admitted || typeof admitted !== 'object' || !('runId' in admitted) || typeof admitted.runId !== 'string') return admitted;
        runId = admitted.runId;
      }
      if (fixtures.nativeGoal?.opens) goalRuntimeOpened = true;
      await fixtures.observeNativeStart?.(sessionId, request, options, runId);
      let value: JsonValue = 'native result';
      const instructions = typeof request.instructions === 'string' ? request.instructions : '';
      if (request.intent === 'agent') {
        if (fixtures.agentResult !== undefined) {
          value = fixtures.agentResult;
        } else if (instructions.includes('Before this goal') || instructions.includes('Is this change ready')) {
          events.push('second-opinion');
          value = { verdict: fixtures.opinion ?? 'agree', confidence: 0.8, risks: [], missingEvidence: [], nextStep: 'review',
            ...(fixtures.opinionConditionAnswers ? { conditionAnswers: fixtures.opinionConditionAnswers } : {}) };
        } else if (instructions.includes('Return a document explaining')) {
          events.push('synthesis'); value = { document: 'A plan', proposal: { invalid: true } };
        } else if (instructions.includes('do these commands still measure the same thing')) {
          value = { answers: [{ conditionId: 'measurement-basis', status: 'met', reason: 'Same workload' }] };
        } else if (instructions.includes('Draft a read-only plan')) {
          value = 'native result';
        } else if (instructions.includes('Rule only on disputed')) {
          events.push('judge'); value = { verdicts: fixtures.judgeVerdicts ?? [] };
        } else {
          events.push('check'); value = fixtures.checks?.[checkIndex++] ?? { verdict: 'converged' };
        }
      } else events.push(String(request.intent));
      const decoded = fixtures.rawAgentOutput && request.intent === 'agent' ? AgentProfile.onBoundedComplete({
        start: { sessionId: null, runId, callId: `call-${runId}`, sidechainId: `sidechain-${runId}`,
          intent: 'agent', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions, resultContract: ExecutionRunResultContractV1Schema.parse(request.resultContract),
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived',
          ioMode: 'request_response', startedAtMs: 1 },
        rawText: fixtures.rawAgentOutput(value), finishedAtMs: 2,
      }) : undefined;
      nativeRuns.set(runId, { localInputId: typeof request.localInputId === 'string' ? request.localInputId : '',
        value: decoded ? StrictJsonValueSchema.parse(decoded.toolResultOutput) : value,
        ...(decoded ? { failed: decoded.status === 'failed' } : {}),
        intent: typeof request.intent === 'string' ? request.intent : 'agent' });
      return { runId, callId: `call-${runId}`, sidechainId: `sidechain-${runId}` };
    },
    executionRunGet: async (_sessionId, input, options) => {
      const run = nativeRuns.get(input.runId);
      if (!run && fixtures.nativeDetachedRuns?.executionRunGet) {
        return await fixtures.nativeDetachedRuns.executionRunGet(_sessionId, input, options);
      }
      if (!run) throw new Error('Missing native run');
      return { run: { runId: input.runId, callId: `call-${input.runId}`, sidechainId: `sidechain-${input.runId}`,
        intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'workspace_write',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1,
        inputTurns: { occurrenceId: `occurrence-${input.runId}`, last: {
          turnId: `turn-${run.localInputId}`, inputIds: [run.localInputId], state: run.failed ? 'failed' : 'completed',
          ...(!run.failed ? { result: { kind: typeof run.value === 'string' ? 'text' : 'json', value: run.value } } : {}),
        } } } };
    },
    ...(fixtures.startWalkthrough ? { executionRunAction: async (_sessionId, { actionId, input }) => {
      if (actionId !== 'review.walkthrough') throw new Error(`Unexpected Run Action: ${actionId}`);
      return fixtures.startWalkthrough!(ReviewWalkthroughRequestSchema.parse(input));
    } } satisfies Pick<ActionExecutorDeps, 'executionRunAction'> : {}),
    reviewEnginesList: async request => {
      reviewInventoryReads.push(request);
      if (fixtures.reviewCatalogRefusal) throw createActionExecuteFailureError({ ok: false,
        errorCode: 'ACP_CATALOG_UNAVAILABLE', error: 'ACP_CATALOG_UNAVAILABLE',
        failureCause: { phase: 'acp_catalog.snapshot.source_stale', errorClass: 'Error', errorCode: 'ACP_CATALOG_UNAVAILABLE',
          nativeErrorReason: 'source-stale', httpStatus: null } });
      return { items: [...(fixtures.deepSecEngine ? [fixtures.deepSecEngine] : []), ...[engine, otherEngine, ...(fixtures.additionalEngine ? [fixtures.additionalEngine] : [])].map((value) => ({
        value, engineId: value, label: value, enabled: true, capabilities: {
          structuredNarration: fixtures.startWalkthrough !== undefined,
          ...(fixtures.sessionTranscriptGet ? { sessionTranscript: true } : {}),
        } }))] } satisfies { items: ReviewEngineListItem[] };
    },
    agentsBackendsList: async () => ({ items: [engine, otherEngine, ...(fixtures.additionalEngine ? [fixtures.additionalEngine] : [])].map((targetKey) => ({ targetKey, label: targetKey, enabled: true })) }),
    sessionUserActionAnswer: fixtures.sessionUserActionAnswer,
    sessionStatusGet: async ({ sessionId, context }) => {
      if (sessionId === 'origin' && fixtures.sourceMetadata?.sessionStartSettingsV1) {
        context?.captureReviewSessionStartSettings?.(fixtures.sourceMetadata.sessionStartSettingsV1.automaticFixRounds);
      }
      return { session: { id: sessionId, title: 'Selected reviewer', createdAt: 1, updatedAt: 1,
        active: true, activeAt: 1, encryption: null, path: workspace.directory, machineId: workspace.machineId },
        ...(fixtures.triggeringPendingRequest ? { triggeringPendingRequest: fixtures.triggeringPendingRequest } : {}) };
    },
    reviewCommentAction: Object.assign(async ({ actionId, input, reviewCommentPrincipal }: Parameters<NonNullable<ActionExecutorDeps['reviewCommentAction']>>[0]) => {
      if (fixtures.requireReviewWorkflowReadProof && actionId === 'reviews.comments.list'
        && !reviewCommentPrincipal?.workflowScope) {
        return { ok: false, errorCode: 'review_comment_permission_denied', error: 'The shared host requires the exact Workflow invocation' };
      }
      if (actionId === 'reviews.comments.get') {
        const { commentId } = input as { commentId: string };
        commentReads.push({ actionId, commentId });
        const comment = fixtures.comments?.().find((entry) => entry.id === commentId);
        return comment ? { comment } : { ok: false, errorCode: 'review_comment_not_found', error: 'review_comment_not_found' };
      }
      if (actionId !== 'reviews.comments.list') {
        events.push(actionId);
        if (!fixtures.commentWrite) throw new Error('Unexpected canonical comment write');
        return fixtures.commentWrite(actionId, input, reviewCommentPrincipal);
      }
      const request = input as { limit?: number; cursor?: string; sessionId?: string };
      commentReads.push({ actionId });
      if (request.sessionId) reviewReads.push(request.sessionId);
      const comments = fixtures.comments?.() ?? [];
      const filtered = fixtures.useReviewCommentListFilters
        ? comments.filter(createReviewCommentListPredicate(ReviewCommentListActionRequestV1Schema.parse(input)))
        : comments;
      const offset = request.cursor ? Number(request.cursor) : 0;
      const limit = request.limit ?? 50;
      const items = filtered.slice(offset, offset + limit);
      events.push('comments'); return { items, cursor: offset + limit < filtered.length ? String(offset + limit) : null };
    }, {
      // The native HTTP boundary publishes findings through the batch transport.
      createBatch: async (items: readonly Pick<Parameters<NonNullable<ActionExecutorDeps['reviewCommentAction']>>[0], 'input'>[]) =>
        Promise.all(items.map(async ({ input }) => {
          if (!fixtures.commentWrite) throw new Error('Unexpected canonical comment batch');
          const result = ReviewCommentActionOutputSchemasV1['reviews.comments.create'].parse(
            await fixtures.commentWrite('reviews.comments.create', input),
          );
          return { ok: true as const, comment: result.comment, replayed: false };
        })),
    }),
    notificationsNotifyMe: async (input) => { notifications.push(input); return { attemptedChannels: 1, deliveredChannels: 1 }; },
    sessionSendMessage: async ({ sessionId, message, context }) => {
      sentMessages.push({ sessionId, message });
      sentPermissions.push(context?.actionCaller?.kind === 'workflowRun' ? context.actionCaller.authorization.admittedPermissionCeiling : undefined);
      return fixtures.messageRefusal ? { status: 'rejected', code: fixtures.messageRefusal }
        : { status: 'accepted', localId: `fix-${sentMessages.length}` };
    },
    sessionGoalSet: async (input) => {
      goals.push({ sessionId: input.sessionId, status: input.status });
      if (fixtures.completeGoalUnavailable && input.status === 'complete') {
        return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
      }
      if (fixtures.happierGoal || fixtures.nativeGoal) {
        expect(input.sessionId).toBe('origin');
        return await goalControl('set', SessionGoalSetRequestV1Schema.parse({
          objective: input.objective, status: input.status, tokenBudget: input.tokenBudget,
          expectedRevision: input.expectedRevision,
        }), input.context?.authority ?? 'account_automation', input.context);
      }
      return { ok: true };
    },
    workflowAction: Object.assign(async (args: Parameters<NonNullable<ActionExecutorDeps['workflowAction']>>[0]): ReturnType<NonNullable<ActionExecutorDeps['workflowAction']>> => {
      if (args.actionId === 'workflow.run.get') fixtures.onWorkflowRunRead?.(args.context.actionRequestId);
      if (args.actionId === 'workflow.run.invocations.list' && fixtures.readWorkflowAction) return fixtures.readWorkflowAction(args);
      if (args.actionId === 'workflow.run.start' || args.actionId === 'workflow.run.get' || args.actionId === 'workflow.run.cancel'
        || args.actionId === 'workflow.run.invocations.get' || args.actionId === 'workflow.run.invocations.publish_draft'
        || args.actionId === 'workflow.run.invocations.list') {
        return workflowActionIngress ? workflowActionIngress(args) : runOwner.execute(args);
      }
      if (args.actionId === WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1 && workflowActionIngress) {
        return workflowActionIngress(args);
      }
      if (fixtures.workflowAction) return fixtures.workflowAction(args);
      const { actionId, input } = args;
      if (actionId !== 'workflow.trigger.remove') throw new Error('Unexpected native Workflow Action');
      const removal = WorkflowTriggerRemoveRequestV1Schema.parse(input);
      if (fixtures.happierGoal) {
        expect(await goalControl('get')).toMatchObject({ nativeGoalOwner: false,
          workState: { items: [expect.objectContaining({ origin: 'happier', status: 'complete' })] } });
      }
      removedTriggers.push(removal); events.push('detach');
      return { set: { automationId: 'origin-automation', revision: 1, enabled: false, health: 'available', triggers: [] } };
    }, { prepareTriggerMutation: fixtures.workflowAction?.prepareTriggerMutation }),
    scmActionExecute: async (request) => {
      const { actionId, input } = request;
      if (fixtures.realReviewComparison && (actionId === 'scm.diffSummary.capture' || actionId === 'scm.status.snapshot')) {
        if (actionId === 'scm.diffSummary.capture') fixtures.observeReviewComparison?.(ScmComparisonCaptureInputSchema.parse(input), request.context);
        return executeScmActionOperation({
          actionId, input, workingDirectory: workspace.directory,
          readPullRequestComparisonPage: fixtures.readPullRequestComparisonPage,
          registry: createScmBackendRegistry([createGitBackend()]), authorizeSession: async id => id === 'origin' || id === undefined,
        });
      }
      if (actionId === 'scm.diffSummary.capture') {
        if (fixtures.scmComparison) return await fixtures.scmComparison(ScmComparisonCaptureActionInputSchema.parse(input));
        const capture = ScmComparisonCaptureInputSchema.parse(input);
        const source = capture.source ?? { kind: 'workingTree' as const };
        const id = capture.comparisonId ?? 'c'.repeat(64);
        return ScmComparisonCaptureOutputSchema.parse({ success: true, comparison: { id, source,
          repository: { rootPath: capture.cwd }, endpoints: {}, inventory: { state: 'complete',
          files: fixtures.emptyReviewComparison ? [] : [{ path: 'a.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
          evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] }], reasons: [] } },
          metadata: { source, sourceKey: id } });
      }
      if (actionId === 'scm.log.list' && fixtures.scmHead) {
        const sha = fixtures.scmHead();
        return { success: true, entries: [{ sha, shortSha: sha.slice(0, 7), authorName: 'Agent',
          authorEmail: 'agent@example.test', timestamp: 1, subject: 'Fix', body: '' }] };
      }
      if (actionId === 'scm.remote.push' && fixtures.workspaceScm) return { success: true };
      if (actionId !== 'scm.pullRequest.openOrReuse') throw new Error(`Unexpected native SCM Action: ${actionId}`);
      return await openPullRequest(request);
    },
  };
  // This intentionally partial native-transport fixture fails loudly if a
  // built-in reaches a boundary not included in its recipe.
  const executor = createActionExecutor(nativeDeps as ActionExecutorDeps);
  const context = (params: Parameters<typeof buildWorkflowActionContext>[0] & { originSessionId?: string; role?: unknown;
    inputRoles?: NonNullable<ActionExecutorContext['agentStartContext']>['roles'] }): ActionExecutorContext => {
    const role = ResolvedRoleV1Schema.safeParse(params.role);
    return {
    ...buildWorkflowActionContext(params, fixtures.requesterWorkAttributionV1),
    ...(fixtures.machineAdmission ? { machineAdmission: fixtures.machineAdmission, verifyMachineAdmissionCurrent: async () => true } : {}),
    surface: 'agent', serverId, authority: 'account_automation', callerPermissionMode: params.authorization.admittedPermissionCeiling,
    ...(fixtures.actionsSettings ? { actionsSettings: fixtures.actionsSettings } : {}),
    ...(fixtures.bypassCommandApprovals ? { bypassApprovals: true } : {}),
    ...(fixtures.readApprovalProfile || fixtures.deepSecEngine || fixtures.appShellAction || fixtures.approvalsUpdate
      ? { serverIdentityId: 'home', runtimeAccountId: accountId } : {}),
    defaultSessionId: params.originSessionId ?? null,
    sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
    agentStartContext: { caller: { kind: 'originless', runId: params.runId, runDepth: params.workDepth ?? 0,
      ...(params.originSessionId ? { runOriginSessionId: params.originSessionId } : {}) },
      baseline: { machineId: workspace.machineId, directory: workspace.directory }, ledSubtreeSessionIds: [],
      callerPermissionCeiling: params.authorization.admittedPermissionCeiling,
      ...(params.authorization.callerLimits ? { callerLimits: params.authorization.callerLimits } : {}),
      roles: { ...params.inputRoles, ...(role.success ? { [role.data.roleId]: role.data } : {}) }, workDepthLimit: fixtures.workDepthLimit ?? 4 },
    executionRunTargetMachineId: workspace.machineId,
    externalActionTarget: { kind: 'machine', machineId: params.workspace?.machineId ?? workspace.machineId,
      project: { machineId: params.workspace?.machineId ?? workspace.machineId, directory: workspace.directory } },
  }; };
  const freshConversations = createProductionWorkflowConversationOwner({ machineId: workspace.machineId,
    createFreshConversation: async ({ selection, launch, workspace: selectedWorkspace, sessionStartBaseProvenance, creationKey }) => {
      if (fixtures.observeWorkerWorkspace && !launch) {
        fixtures.observeWorkerWorkspace(selectedWorkspace, sessionStartBaseProvenance);
        return { sessionId: fixtures.workSessionId!, ...selectedWorkspace };
      }
      if (fixtures.onFreshSessionStart) fixtures.onFreshSessionStart(launch);
      else {
        expect(launch).toMatchObject({ agentTarget, permissionMode: 'read-only',
          configuration: { workspaceWrites: 'deny' }, executionTarget: { serverId: 'home', machineId: 'machine' } });
        expect(selection.permissionMode).toBe('read-only');
      }
      const sessionId = typeof fixtures.freshSessionId === 'function' ? fixtures.freshSessionId() : fixtures.freshSessionId!;
      fixtures.onFreshSessionCreated?.(sessionId, creationKey, selection.modelSelection?.ref.modelId);
      return { sessionId, ...selectedWorkspace };
    },
    resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    resolveExistingSessionConversation: async () => { throw new Error('Unexpected existing model Session'); },
  });
  const usesFreshModelConversation = (params: Parameters<WorkflowStepExecutor>[0]) =>
    fixtures.freshSessionId !== undefined && params.participant?.kind === 'model';
  const usesFreshOwnedConversation = (params: Parameters<WorkflowStepExecutor>[0]) =>
    (params.execution.conversation?.kind !== 'from_step' && usesFreshModelConversation(params))
    || (fixtures.freshSessionId !== undefined && params.execution.conversation?.kind === 'fresh')
    || (fixtures.observeWorkerWorkspace !== undefined && params.step.id === 'acquire-work-session');
  const session = createWorkflowSessionStepExecutor({ credentials, originSessionInput: fixtures.originSessionInput,
    materializeReview: input => materializeWorkflowSessionReview({ ...input,
      context: context({ runId: input.params.runId, authorization: input.params.authorization }),
      comments: nativeDeps.reviewCommentAction!, workspace: { machineId: workspace.machineId, path: workspace.directory },
      readTryItView: fixtures.readTryItView,
      agentId: 'session-agent', serverId: 'home',
    }),
    prepareConversation: async (params) => {
      fixtures.observeSessionStart?.(params);
      sessionStep = params;
      if (usesFreshOwnedConversation(params)) return freshConversations.prepare(params);
      const conversation = fixtures.workSessionId || fixtures.freshSessionId
        ? params.conversationBinding ?? params.execution.conversation : params.execution.conversation;
      const producer = (fixtures.workSessionId || fixtures.freshSessionId) && conversation?.kind === 'from_step'
        ? await params.producerBinding?.resolve(conversation.producer) : undefined;
      const execution = producer?.execution;
      const sessionId = execution?.kind === 'session' || execution?.kind === 'session_ready' ? execution.sessionId
        : conversation?.kind === 'existing_session' ? conversation.sessionId
          : conversation?.kind === 'fresh' && fixtures.workSessionId ? fixtures.workSessionId : 'origin';
      sessionTargets.push(sessionId);
      sessionSteps.set(sessionId, params);
      return { kind: 'workflow_session_conversation', existing: { sessionId, ...(fixtures.observeWorkerWorkspace || fixtures.freshSessionId || managedCreations.has(params.runId) ? params.workspace : workspace) },
        ...(params.execution.conversation?.kind === 'origin_session' ? { inputPath: 'origin_session' as const } : {}) };
    },

    materializeConversation: async (prepared, params) => {
      const fresh = usesFreshOwnedConversation(params);
      const sessionId = fresh ? (await freshConversations.materialize(prepared, params)).sessionId : prepared.existing?.sessionId ?? 'origin';
      if (fresh) { sessionTargets.push(sessionId); sessionSteps.set(sessionId, params); }
      return { sessionId, machineAdmissionTransport: async request => ({ status: 'accepted', localId: request.localId }) };
    },
    sessionInput: { enqueue: fixtures.sessionInputEnqueue ?? (async (request) => {
      if (request.reviewVerification) pendingVerification.set(request.sessionId, request.reviewVerification);
      return { status: 'accepted', localId: `pending-${enqueueIndex++}` };
    }),
      observe: async (request) => {
        const currentStep = sessionSteps.get(request.sessionId) ?? sessionStep;
        if (!currentStep) throw new Error('Missing native session input');
        const step = currentStep;
        sessionInputs.push({ sessionId: request.sessionId, stepId: step.step.id, text: step.input.text });
        events.push(step.step.id);
        if (fixtures.observeSessionInput) return fixtures.observeSessionInput(request);
        await request.onInputMaterialized?.(1);
        if (fixtures.sessionInputResult) return { ok: true, sessionId: request.sessionId, localId: request.localId,
          result: await fixtures.sessionInputResult(request.sessionId, request.localId) };
        const value = await fixtures.session?.(step.step.id, step.input, step) ?? 'session finished';
        const replyOutcome = fixtures.reply?.(request.sessionId, step.step.id);
        return { ok: true, sessionId: request.sessionId, localId: request.localId,
          ...(replyOutcome ? { replyOutcome } : {}),
          result: replyOutcome && replyOutcome.kind !== 'answer' ? { kind: 'fulfilled', outcome: replyOutcome }
            : { kind: 'final_text', text: typeof value === 'string' ? value : JSON.stringify(value) } };
      },
    },
  });
  const detachedRun = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor: executor, workDepth: 0,
    resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    buildActionContext: context,
  });
  const readRunUsage = (runId: string) => {
    const usage = createWorkflowRunUsageAccumulatorV1();
    for (const row of store.list()) if (row.runId === runId) usage.add(row);
    return usage.read();
  };
  const { readRunControl } = fixtures;
  const coordinator = (projectWorkspace: WorkflowWorkspaceDescriptor = workspace, visibleTeamId?: string | null) => createWorkflowCoordinator({
    serverId,
    browserAccountId: accountId,
    ...(fixtures.createReviewPermissionRequestStore ? { createReviewPermissionRequestStore: fixtures.createReviewPermissionRequestStore } : {}),
    store: fixtures.beforeInvocationCommit || fixtures.onInvocationCommitted ? {
      ...store,
      commitFact: async (params) => {
        fixtures.beforeInvocationCommit?.(params);
        const row = await store.commitFact(params);
        fixtures.onInvocationCommitted?.(row);
        return row;
      },
    } : readRunControl ? {
      ...store,
      readControl: readRunControl,
      confirmReviewHolds: async request => ({
        ...await store.confirmReviewHolds(request),
        control: await readRunControl(),
      }),
    } : store,
    executeStep: createWorkflowStepExecutorDispatcher({ session, detachedRun }),
    settleFinalActionReport: fixtures.settleFinalActionReport,
    settleStepResult: createWorkflowGoalCheckSettlement(async ({ originSessionId, batch }) => {
      expect(originSessionId).toBe('origin');
      await fixtures.beforeGoalCheckPublish?.(batch);
      const admitted = fixtures.goalCheckTrigger;
      const publication = admitted
        ? await readWorkflowGoalCheckBatchForTrigger(batch, admitted.firing, admitted.read)
        : batch;
      const saved = writeSessionGoalCheckAnswersV1(goalMetadata, publication, Date.now());
      if (!saved.ok) return 'changed';
      if (saved.metadata !== goalMetadata) {
        goalReceiptWrites += 1;
        goalMetadata = saved.metadata;
      }
      if (!saved.current) return 'changed';
      return readSessionWorkStatePrimaryGoalV1(saved.workState)?.status === 'complete' ? 'reached' : 'current';
    }, { readCurrent: params => store.readCurrent(params) }, readReviewRound),
    resolveWorkspace: createCoordinatorWorkspaceResolver({ store, projectWorkspace,
      originalCommittedRevision: fixtures.originalCommittedRevision, scm: {
      inspectLocation: async () => ({ inspection: { rootPath: workspace.checkoutRootPath } }),
      verifyRecordedWorkspace: async (descriptor, creationIntent) => verifyWorkflowWorkspaceCurrentness(descriptor, {
        creationIntent, pathIsDirectory: async () => true,
        inspectLocation: async () => ({ inspection: { rootPath: workspace.checkoutRootPath } }),
      }),
      ...fixtures.workspaceScm,
    } }),
    sessionContext: fixtures.sessionContext ?? {
      resolveSessionContext: async (recentTurns) => {
        const goal = readSessionWorkStateV1FromMetadata(goalMetadata)?.items.find(item => item.kind === 'goal');
        return {
          // As the Session context reader hands it over: a check never sees where a value comes from.
          goal: goal?.conditions ? { ...goal, conditions: goal.conditions.map(projectWorkflowGoalCriterionV1) } : goal,
          usage: { kind: 'unavailable' },
          turns: recentTurns > 0 && fixtures.recentSessionTurn
            ? [{ initiator: 'user', text: fixtures.recentSessionTurn }] : [],
          truncated: false,
        };
      },
      resolveSessionContextField: async (field) => {
        if (field === 'goal.currentRevision') {
          return readSessionWorkStateV1FromMetadata(goalMetadata)?.items.find(item => item.kind === 'goal')?.revision ?? null;
        }
        const value = field === 'usage.tokensUsed' ? fixtures.usage : fixtures.budget;
        if (value === undefined) throw new WorkflowInputResolutionError('missing_reference');
        return value;
      },
    }, action: { executor, buildContext: async params => context({ ...params, visibleTeamId }),
      observeApproval: fixtures.observeApproval,
      // The remote daemon boundary consumes the exact snapshot admitted by the real Run owner.
      observeWorkflow: async target => {
        const run = await runRetained(target.runId);
        const usageSummary = readRunUsage(target.runId);
        return { observation: 'terminal', matchedCondition: 'terminal', result: run.finalOutput,
          run: { ...runSummary(target.runId), state: run.state, ...(run.reason ? { errorCode: run.reason } : {}),
            ...(usageSummary ? { usageSummary } : {}) } };
      },
      observeRun: fixtures.observeNativeRun ?? (async (run) => nativeRuns.get(run.runId)?.intent === 'review'
        && (fixtures.reviewerProvisioningRefusal === 'retained'
          || (fixtures.reviewerProvisioningRefusal === 'first' && run.key === 'step-1-reviewer-1'))
        ? readActionCompletionRunObservationV1({ run: {
          status: 'failed', startedAtMs: 1, finishedAtMs: 2,
          error: { code: 'connected_service_run_materialization_blocked',
            ...(fixtures.reviewerProvisioningRefusal === 'first' ? { inputDispatch: 'not_attempted' as const } : {}) },
        } })
        : fixtures.reviewerFailureCode && nativeRuns.get(run.runId)?.intent === 'review'
        ? { kind: 'failed', code: fixtures.reviewerFailureCode }
        : { kind: 'completed', result: nativeRuns.get(run.runId)?.intent === 'plan' ? nativeRuns.get(run.runId)!.value : {}, commentIds: [...(fixtures.panelCommentIds ?? fixtures.comments?.().map((comment) => comment.id) ?? [])],
          reviewedFingerprint: 'panel-fingerprint', materialization: fixtures.reviewPartial
            ? { kind: 'partial', errorCode: 'review_materialization_partial' } : { kind: 'complete' },
          ...(fixtures.reviewerUsage ? { usage: fixtures.reviewerUsage } : {}) }),
    },
  });
  const runRetained = async (runId: string, controller = new AbortController()) => {
    const snapshot = openRetainedSnapshot(runId);
    activeRuns.set(runId, { runId, attempt: 1, controller });
    try {
      const visibleTeamId = readAdmittedWorkflowRunVisibleTeamIdV1('plain', snapshot, keyCensus(runId));
      const run = await coordinator(managedCreations.has(runId) ? snapshot.workspaceTarget.project : workspace, visibleTeamId)
        .run({ ...snapshot, runId, signal: controller.signal,
        ...(snapshot.origin?.kind === 'direct' && snapshot.origin.originSessionId
          ? { originSessionId: snapshot.origin.originSessionId } : {}) });
      terminalWorkflows.set(runId, run);
      return run;
    } catch (error) {
      // The Home fixture observes the lost executor while its committed invocation facts survive.
      if (error instanceof WorkflowRuntimeInterruption) terminalWorkflows.set(runId, { state: 'interrupted', reason: error.message });
      throw error;
    } finally {
      activeRuns.delete(runId);
    }
  };
  let goalInitialized = false;
  return { get store() { return store; }, get goalReceiptWrites() { return goalReceiptWrites; }, events, launches, notifications, goals, removedTriggers, scmRequests, reviewReads, commentReads, sessionTargets, sessionInputs, sentMessages, sentPermissions, aggregateReads, pendingVerification, reviewInventoryReads,
    nativeGoalCalls,
    reopenGoal: () => { goalRuntimeOpened = false; return goalControl('get'); },
    readReviewMetadata: reviewRecords.readMetadata,
    readReviewTransportCounts: reviewRecords.readTransportCounts,
    readReview: (reviewId: string) => reviewRecords.read(reviewId),
    editReviewBody: reviewRecords.editBody,
    readRunUsage, runRetained, retainSnapshot, openRetainedSnapshot, executeHomeStorage, executeAction: executor.execute.bind(executor), readGoal: () => goalControl('get'),
    saveGoal: async (request: SessionGoalSetRequestV1) => {
      const result = await goalControl('set', request);
      if (SessionGoalGetResponseV1Schema.safeParse(result).data?.workState) goalInitialized = true;
      return result;
    },
    admitReview: (reviewInput: ReviewStartInput) => reviewRecords.start({ reviewId: 'review', title: 'Review',
      subjectKind: 'repository', sourceKind: 'workflow', reviewerIds: reviewReviewerIdsForStartV1(reviewInput), startedAt: 1 })
      .then(({ reviewRound }) => reviewRound),
    runAccepted: async (snapshot: Awaited<ReturnType<typeof accepted>>, origin = true, runId = 'builtin-run', signal?: AbortSignal) => {
      retainSnapshot(runId, snapshot);
      return coordinator().run({ ...openRetainedSnapshot(runId), runId, signal, ...(origin ? { originSessionId: 'origin' } : {}) });
    },
    run: async (definition: WorkflowDefinitionV1, evidence: Record<string, WorkflowJsonValue> = {}, origin = true, runId = 'builtin-run') => {
      store = createInMemoryWorkflowCoordinatorStore();
      if (fixtures.nativeGoal && !goalInitialized) {
        goalMetadata = mergeSessionWorkStateMetadataV1({ metadata: goalMetadata, nextOwned: {
          v: 1, backendId: fixtures.nativeGoal.kind, updatedAt: 1,
          items: [{ id: 'goal:native', kind: 'goal', origin: 'vendor', title: 'Finish the objective',
            status: 'active', updatedAt: 1, conditions: fixtures.goalConditions }],
        } });
        goalInitialized = true;
      }
      if (fixtures.happierGoal && !goalInitialized) {
        SessionGoalGetResponseV1Schema.parse(await goalControl('set', {
          objective: 'Finish the objective',
          ...(fixtures.goalConditions === undefined ? {} : { conditions: fixtures.goalConditions }),
        }));
        goalInitialized = true;
      }
      const keepGoing = resolveBuiltinWorkflowDefinitionV1('keep-going');
      const snapshot = await accepted(definition, evidence, origin, fixtures.discussionRead !== undefined, {
        ...(keepGoing && definition === keepGoing.definition ? {
          source: { kind: 'catalog', ref: 'builtin:keep-going', version: keepGoing.version },
        } : {}),
        contributedActions: fixtures.contributedActions,
        ...(definition === builtin('keep-going') ? {
          source: { kind: 'catalog' as const, ref: 'builtin:keep-going' as const, version: 1 },
          effects: { readOriginGoal: async (sessionId: string) => {
            if (sessionId !== 'origin') return null;
            const goal = readSessionWorkStateV1FromMetadata(goalMetadata)?.items.find(item => item.kind === 'goal');
            return goal?.revision ? { id: goal.id, revision: goal.revision, conditions: goal.conditions } : null;
          } },
        } : {}),
        ...(fixtures.reviewSessionAccess
          ? { admission: { kind: 'user' }, observeSessionAccess: () => fixtures.reviewSessionAccess!(++sessionAccessObservations) }
          : {}),
      });
      retainSnapshot(runId, snapshot);
      const outcome = await coordinator().run({ ...snapshot, runId, ...(origin ? { originSessionId: 'origin' } : {}) });
      if (outcome.state === 'failed') throw new Error(JSON.stringify({ outcome,
        failures: store.list().filter((row) => row.lifecycle === 'failed').map((row) => ({ blockId: row.blockId, reason: row.reason,
          ...(row.validationIssues ? { validationIssues: row.validationIssues } : {}) })), events }));
      return outcome;
    },
  };
}

type ReviewNativeRunOptions = NonNullable<Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2]>;

async function withDeepSecSpawn(run: (fixture: Readonly<{
  accountId: string;
  directory: string;
  bin: string;
  native: Pick<ActionExecutorDeps, 'executionRunStart' | 'executionRunGet'>;
  assertSpawned: (count?: number) => Promise<void>;
  assertReadOnlyRefusal: (triggerAsk: boolean) => Promise<void>;
}>) => Promise<void>): Promise<void> {
  await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true, machineId: defaultWorkspace.machineId,
    prepareAccountRoleOverrides: true, runtimePluginIds: [DEEPSEC_PLUGIN.manifest.id, otherAgentTarget.identity.pluginId, 'happier.scm.backend.git'],
    machineRunAgentIsolation: requester => ({
      requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
      read: () => undefined,
    }),
    run: async fixture => {
      await runGit(fixture.directory, ['init']);
      await writeFile(join(fixture.directory, 'example.ts'), 'export const value = 1;\n');
      const marker = join(fixture.directory, 'deepsec-spawned');
      const bin = join(fixture.directory, 'fixture-bin');
      await writeExecutableShim({ dir: bin, fileName: 'deepsec',
        contents: `#!/bin/sh\nprintf '%s\\n' "$*" >> "${marker}"\nexit 0\n` });
      await writeExecutableShim({ dir: bin, fileName: 'claude',
        contents: '#!/bin/sh\nprintf "2.0.0"\nexit 0\n' });
      vi.stubEnv('PATH', [bin, process.env.PATH].join(delimiter));
      const bridge = fixture.bridge!;
      const native = createExecutionRunRpcActionDeps({ manager: bridge,
        context: { sessionId: null, cwd: fixture.directory, machineId: defaultWorkspace.machineId,
          serverId: 'home', serverUrl: fixture.serverHttpBaseUrl, runtimeAccountId: fixture.requesterWorkAttributionV1.accountId,
          readPromptCredentials: async () => fixture.credentials },
        isExecutionRunsEnabled: () => true,
        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
      });
      const startNative = vi.fn(native.executionRunStart);
      const assertSpawned = async (count = 1) => {
        expect(startNative).toHaveBeenCalledTimes(count);
        const attempt = startNative.mock.calls[count - 1];
        expect(attempt?.[2]?.actionCaller).toMatchObject({ kind: 'workflowRun', stepSavedByOwner: true,
          authenticatedStarterPolicySurface: 'ui' });
        const started = await startNative.mock.results[count - 1]?.value;
        expect(started).toMatchObject({ runId: expect.any(String) });
        const nativeId = started && 'runId' in started ? String(started.runId) : '';
        await bridge.waitForTerminal(nativeId);
        const state = bridge.get(nativeId);
        const commands = await readFile(marker, 'utf8').catch(() => '');
        expect(commands.split('\n').filter(command => command.startsWith('scan ')),
          JSON.stringify({ status: state?.status, error: state?.error, commands })).toHaveLength(count);
      };
      const assertReadOnlyRefusal = async (triggerAsk: boolean) => {
        expect(startNative).toHaveBeenCalledOnce();
        expect(startNative.mock.calls[0]?.[2]?.workflowTriggerAsk === true).toBe(triggerAsk);
        expect(startNative.mock.calls[0]?.[2]?.actionCaller).toMatchObject({ kind: 'workflowRun' });
        expect(startNative.mock.calls[0]?.[2]?.actionCaller).not.toHaveProperty('stepSavedByOwner');
        const started = await startNative.mock.results[0]?.value;
        const nativeId = started && 'runId' in started ? String(started.runId) : undefined;
        if (nativeId) await bridge.waitForTerminal(nativeId);
        expect(nativeId ? bridge.get(nativeId)?.error?.code : started && 'errorCode' in started ? started.errorCode : undefined,
          JSON.stringify({ started, caller: startNative.mock.calls[0]?.[2]?.actionCaller })).toBe('role_policy_unenforceable');
        expect(await readFile(marker, 'utf8').catch(() => '')).toBe('');
      };
      onTestFinished(() => { vi.unstubAllEnvs(); });
      await run({ accountId: fixture.requesterWorkAttributionV1.accountId, directory: fixture.directory, bin,
        native: { ...native, executionRunStart: startNative }, assertSpawned, assertReadOnlyRefusal });
    },
  });
}

async function openNativeReviewTools(params: {
  context: NonNullable<ReviewNativeRunOptions['runtimeAccountContext']>;
  requester: AdmittedRequesterSessionBootstrap;
  installedExecutor: ReturnType<typeof createCliActionExecutorFromCredentials>;
  directory: string;
  runId: string;
  actorAccountId: string;
  installationId?: string;
  reviewVerification?: ReviewVerificationScopeV1;
  approvalProfileId?: string;
}) {
  const { context, requester, installedExecutor, directory, runId, reviewVerification, approvalProfileId } = params;
  const admission = context.machineAdmission;
  if (!admission) throw new Error('Requester admission is missing');
  const controller = new AbortController();
  const { signal } = controller;
  const isOccurrenceCurrent = () => !signal.aborted;
  const exec = createStablePluginExecService({ signal, isOccurrenceCurrent,
    agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, accountAutomation: true, requester: requester.attribution },
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    async resolveExecutable() { throw new Error('The fixture has no native process'); },
    async resolvePath() { throw new Error('The fixture has no path lookup'); },
  });
  const placement = await admitAgentNativeMcpPlacementForHost(exec, signal);
  if (!placement) throw new Error('The native Run MCP placement is missing');
  const actions = createPluginInvocationActionsService({ seed: {
    ...createPluginActionCallerMaterializationFixture('acme.verifier'),
    plugin: { id: 'acme.verifier', version: '1.0.0' }, contribution: { id: 'verifier', qualifiedId: 'acme.verifier/agents/verifier' },
    occurrenceId: 'review-verifier', surface: 'agent', signal, isOccurrenceCurrent,
    processOwner: { kind: 'run', runId },
    approvalContext: { ...context,
      machineAdmission: { ...admission, actorAccountId: params.actorAccountId, installationId: params.installationId ?? admission.installationId },
      requesterSessionBootstrap: requester, workspaceWrites: 'deny', reviewVerification, approvalProfileId,
    },
  }, actionExecutor: installedExecutor, async invokeContributedAction() { throw new Error('The verifier uses a built-in Action'); } });
  const mcp = await createNativeRunHappierMcpBridge({ services: { ...createUnavailablePluginServices(), actions, exec },
    signal, placement, directory, machineId: admission.machineId, runId,
    readPermission: () => ({ mode: 'read-only', witness: null, reviewVerification }),
  });
  onTestFinished(async () => { controller.abort(); await mcp.dispose(); });
  return (actionId: ActionId, input: unknown) => callSessionMcpTool({ source: 'happier', toolName: 'action_execute',
    args: { actionId, input }, sessionContext: mcp.readContext() });
}

function taskResultActionDefinitions() {
  return [TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1, TRIAGE_READ_ENTRY_DETAIL_ACTION_ID_V1,
    GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1].map(id => {
    const manifest = id === GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1 ? GITHUB_MANIFEST : TRIAGE_MANIFEST;
    const parsedManifest = PluginManifestV2Schema.parse(manifest);
    const action = parsedManifest.contributes.actions.find(action => id === `${parsedManifest.id}/actions/${action.id}`);
    if (!action) throw new Error(`Missing Action: ${id}`);
    return projectDaemonContributedActionDefinition(parsedManifest, action);
  });
}

describe('built-ins through accepted materialization and native leaf adapters', () => {
  it('records the assigned issue source refusal in the Fix Run step', async () => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'fix-assigned-issue');
    const declaration = TRIAGE_MANIFEST.contributes.actions.find(action => action.id === TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.localId);
    if (!starter?.eventSeed || !declaration) throw new Error('Expected the assigned issue starter and its Action');
    const action = projectDaemonContributedActionDefinition(TRIAGE_MANIFEST, declaration);
    const source = { pluginId: GITHUB_MANIFEST.id, localId: 'github-forge' };
    const sourceInstanceId = '00000000-0000-4000-8000-000000000033';
    const repository = { repositoryId: '77', nameWithOwner: 'octo/private-repo' };
    const assignment = normalizeGithubAutomationEvent({ kind: 'issueAssigned', repository,
      issue: { id: '26', number: 26, title: 'Private issue' }, assigneeLogin: 'viewer' });
    const triggerId = 'watch-assignments';
    const firing = { v: 1, kind: 'pluginEvent', ...assignment, sourceSelectorId: '00000000-0000-4000-8000-000000000034',
      occurrenceId: 'issue-26-assigned', occurredAt: 1 } as const;
    const occurrence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
      ...firing, sourceInstanceId, sourceContractVersion: 1,
      observationReceivedAt: 1, filter: { version: 1, result: 'matched' },
    });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: firing }), occurredAt: occurrence.occurredAt,
      evidence: { eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId },
    });
    const evidence = resolveAutomationWorkflowOccurrenceSeed({
      automationId: 'fix-watched-issues', cause, openedEvidence: occurrence.payload, matchedPluginEvent: occurrence,
    });
    const localRef = { kindId: 'issue', collisionScope: 'github:77', entryId: '26' };
    const instance = { v: 1, instance: { source, sourceInstanceId }, localInstanceKey: 'octo/private-repo',
      configuration: { v: 1, token: 'repo-77' }, binding: { purpose: 'github-source', source: 'native',
        service: { pluginId: GITHUB_MANIFEST.id, localId: 'github' } } };
    const login = 'machine-cli-user';
    const detail = `The GitHub sign-in on this computer (${login}) cannot read the issue.`;
    const refusal = { class: 'authentication', code: 'github_unauthorized', detail,
      signIn: { kind: 'machine', login } } as const;
    const { collections, control } = createTestkitCorpusCollections();
    control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: `a${'0'.repeat(42)}`,
      sourceQualifiedId: `${source.pluginId}/${source.localId}`, lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
      configuredAtMs: 1, configured: instance }));
    const executeGet = vi.fn(async (_operation: unknown, input: unknown) => {
      expect(input).toMatchObject({ instance, localRef });
      return { kind: 'unresolved', localRef, failure: refusal };
    });
    const runId = 'assigned-issue-run';
    const context = {
      signal: new AbortController().signal,
      caller: { kind: 'automationRun', runId, automationId: 'watch-assignments' },
      services: {
        storage: { account: { collection: ({ id }: { id: string }) => id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID
          ? collections.sourceInstances : id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks : collections.userMarks } },
        targetedContributions: { observeForSelf: () => ({
          readCurrent: async () => ({ contributions: [{
            contributor: { pluginId: source.pluginId, contributionId: source.localId },
            descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1, operations: { get: {} },
          }] }), dispose() {},
        }) },
        actions: {
          executeAdmittedTargetedOperation: executeGet,
          async execute(ref: { pluginId: string; localId: string }, input: JsonValue) {
            if (ref.pluginId !== TRIAGE_MANIFEST.id) throw new Error('The refused issue must not launch a Session');
            return registeredTriageActionHandler(ref.localId)(input, context);
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const h = harness({ contributedActions: [action],
      invokeContributedAction: async ({ input }) => {
        try {
          return { ok: true, result: await registeredTriageActionHandler(declaration.id)(StrictJsonValueSchema.parse(input), context) };
        } catch (error) {
          const refusal = readPluginActionError(error);
          if (!refusal) throw error;
          return projectContributedActionFailure({ ...refusal, errorCode: refusal.code, error: refusal.message });
        }
      },
    });
    const snapshot = await accepted(starter.definition, evidence, false, false, {
      contributedActions: [action], admission: { kind: 'trigger', workDepth: 0,
        eventOccurrence: { event: occurrence.eventRef, payload: occurrence.payload },
        admitLeaf: async () => { throw new Error('The starter has no Agent step'); },
      } });
    const run = await h.runAccepted(snapshot, false, runId);
    const step = h.store.list().find(row => row.blockId === 'fix');
    expect(executeGet, JSON.stringify({ run, step })).toHaveBeenCalledTimes(1);
    if (!step) throw new Error('The Fix step did not record its failure');
    expect(await h.store.readInvocationBindingRow(step.recordId)).toMatchObject({
      index: { lifecycle: 'failed' },
      progress: { reason: { code: refusal.code,
        message: `Reconnect the source account in PRs & Issues, then try the pull request again. ${detail}` } },
    });
    expect(run.reason).toBe(refusal.code);
    expect(h.launches).toEqual([]);
  });

  it.each([
    { origin: 'automation', decision: 'approve' },
    { origin: 'automation', decision: 'reject' },
    { origin: 'direct', decision: 'approve' },
  ] as const)('settles the assigned issue Fix in Ask after $decision for $origin origin', async ({ origin, decision }) => {
    const question = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const settled = Promise.withResolvers<TargetActionApprovalRequestV1>();
    const fixInputs: unknown[] = [];
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'fix-assigned-issue')!;
    const declaration = TRIAGE_MANIFEST.contributes.actions.find(action => action.id === TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.localId)!;
    const actionDefinition = projectDaemonContributedActionDefinition(TRIAGE_MANIFEST, declaration);
    const automationId = 'fix-assignments';
    const triggerId = 'watch-assignments';
    const runId = origin === 'direct' ? '00000000-0000-4000-8000-000000000ec6'
      : decision === 'approve' ? '00000000-0000-4000-8000-000000000ec4' : '00000000-0000-4000-8000-000000000ec5';
    const sourceInstanceId = '00000000-0000-4000-8000-000000000033';
    const source = { pluginId: GITHUB_MANIFEST.id, localId: 'github-forge' };
    const localRef = { kindId: 'issue', collisionScope: 'github:77', entryId: '26' };
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'octo/private-repo' };
    const assignment = normalizeGithubAutomationEvent({ kind: 'issueAssigned', repository: { repositoryId: '77', nameWithOwner: repository.repository },
      issue: { id: '26', number: 26, title: 'Private issue' }, assigneeLogin: 'viewer' });
    const firing = { v: 1, kind: 'pluginEvent', ...assignment, sourceSelectorId: '00000000-0000-4000-8000-000000000034',
      occurrenceId: 'issue-26-assigned', occurredAt: 1 } as const;
    const occurrence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
      ...firing, sourceInstanceId, sourceContractVersion: 1,
      observationReceivedAt: 1, filter: { version: null, result: 'matched' },
    });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: firing }), occurredAt: occurrence.occurredAt,
      evidence: { eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId },
    });
    const accountId = 'assigned-issue-requester';
    const serverId = 'assigned-issue-home';
    const serverIdentityId = 'srv_assigned-issue-home';
    const target = { serverId, machineId: workspace.machineId };
    const custody = createRequesterHopFixture({ installed: { accountId: 'installed' }, requester: { accountId, storedSession: true }, foreign: { accountId: 'foreign' }, sessionId: 'assignment-origin' });
    const installed = custody.installed.credentials;
    const requester = custody.requester.credentials;
    const profileId = 'fix-full-access';
    const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Fix Full access',
      checkout: 'reuse_workspace', extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: { [otherEngine]: 'bypassPermissions' },
      defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: { [otherEngine]: true }, createdAt: 1, updatedAt: 1 });
    const record = ProfileRecordV1Schema.parse({ v: 1, id: profile.id, enabled: true, promptStack: [], secretBindings: {},
      definition: { kind: 'inline', profile } });
    const page = ProfileRowsListResponseV1Schema.parse({ status: 'listed', rows: [{ id: record.id, revision: 1,
      content: sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), mode: 'plain', material: null, record }) }],
      nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } });
    const launches: unknown[] = [];
    let started: ReturnType<typeof createCurrentSessionProjectionRecordFixture> | undefined;
    const recordLaunch = (raw: unknown) => {
      const request = SpawnDaemonSessionRequestSchema.parse(raw);
      launches.push(request);
      const fields = buildSessionMetadataEnvelopeCreateFields({
        writePolicy: admitAccountWritePolicy({ mode: 'plain' }), credentials: requester, accountEncryptionMode: 'plain',
        storedContentMode: 'plain', agentState: null, metadata: { path: workspace.directory, host: 'fixture', machineId: target.machineId,
          permissionMode: request.permissionMode, sessionCreationCorrespondenceV1: request.sessionCreationCorrespondence },
      });
      started = createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture('assigned-issue-fix'),
        encryptionMode: 'plain', active: true, machineId: target.machineId, dataEncryptionKey: null,
        metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata });
    };
    const machineRead = (method: string) => {
      if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) return preparedDirectory;
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
        protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
          claude: { id: 'claude', title: 'Claude', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
        } },
      };
      if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
        'cli.claude': { ok: true, checkedAt: 1, data: { installed: true, version: '1.0.0', latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
          install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] } },
      } };
      return undefined;
    };
    bindApiSessionSocketMock(socket.io, createApiSessionSocketStub({
      async emitWithAck(event, payload) {
        const method = payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string'
          ? payload.method.replace(`${target.machineId}:`, '') : '';
        const result = machineRead(method);
        if (result !== undefined) return { ok: true, result };
        return new Promise(resolve => {
          if (!respondToExactMachineSessionSpawnRpc({ event, args: [payload, resolve], machineId: target.machineId,
            sessionId: 'assigned-issue-fix', onSpawnRequest: recordLaunch })) {
            resolve({ ok: false, error: 'Unexpected Machine method' });
          }
        });
      },
    }));
    onTestFinished(() => { socket.io.mockReset(); });
    const home = 'https://assigned-issue.test';
    const inHome = <T>(run: () => T) => runWithServerHttpBaseUrl({ serverId, serverApiUrl: home }, run);
    if (origin === 'direct') {
      resetActiveAccountSettingsSnapshotForTests();
      inHome(() => publishAccountActionSettings(requester.token, { v: 1 }));
      onTestFinished(resetActiveAccountSettingsSnapshotForTests);
    }
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === PROFILE_ROWS_ROUTE_V1) {
        expect(options?.headers?.Authorization).toBe(`Bearer ${requester.token}`);
        return { status: 200, data: page };
      }
      if (path === '/v1/account/entity-rows/connected-accounts/purposes') {
        expect(options?.headers?.Authorization).toBe(`Bearer ${requester.token}`);
        return { status: 200, data: { status: 'present', revision: 1,
          content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
      }
      if (path === `/v1/machines/${target.machineId}`) return { status: 200, data: { machine: {
        ...createAvailableSessionSpawnMachineSnapshot(target.machineId), storageMode: 'plain', active: true,
      } } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain', settingsVersion: 1 }) };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v2/sessions/assigned-issue-fix' && started) return { status: 200, data: { session: started } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 1 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1 || path.endsWith('/lastUsedProfile')) return { status: 200, data: { status: 'absent' } };
      throw new Error(`Unexpected Home read: ${path}`);
    });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return Response.json({ id: accountId });
      if (path === '/v1/features') return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId },
        encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } });
      throw new Error(`Unexpected Home fetch: ${path}`);
    });
    const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
      const path = new URL(String(config.url)).pathname;
      if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
      throw new Error(`Unexpected Home request: ${path}`);
    });
    const projectRows = [createPlainProjectAccountRefRow({ id: 'private-checkout', serverId,
      machineId: target.machineId, rootPath: workspace.directory, createdAtMs: 1, projectKey: 'private-repo' })];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      const path = new URL(String(url)).pathname;
      if (path === `${PROFILE_ROWS_ROUTE_V1}/records/read`) {
        expect(body).toMatchObject({ id: profileId });
        expect(options?.headers?.Authorization).toBe(`Bearer ${requester.token}`);
        return { status: 200, data: { row: { status: 'present', revision: 1, content: page.rows[0]!.content },
          transferControl: { status: 'absent' } } };
      }
      if (path.startsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/`)) return projectAccountRowsReadHttpResponse(projectRows, path, body);
      if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
      throw new Error(`Unexpected Home write: ${path}`);
    });
    const preparedDirectory = { ok: true, directory: workspace.directory, directoryKind: 'path',
      directoryCreationRequired: false, checkout: null } as const;
    const directoryRpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async ({ method }) => {
      if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) return preparedDirectory;
      throw new Error(`Unexpected directory request: ${method}`);
    });
    onTestFinished(() => { http.mockRestore(); fetch.mockRestore(); request.mockRestore(); post.mockRestore(); directoryRpc.mockRestore(); });

    const nestedHost = createCliActionHost({
      token: requester.token, credentials: requester, isCredentialCurrent: async () => true, sessionId: '', serverId, serverIdentityId,
      serverHttpBaseUrl: home, mode: 'plain', ctx: null,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: AccountSettingsSchema.parse({}) }),
      machineAdmissionTransport: async () => { throw new Error('The fixture stops at native launch'); },
      machineActionDirectTargetTransport: { machineId: target.machineId, async invoke(method) {
        const result = machineRead(method);
        if (result === undefined) throw new Error(`Unexpected Machine request: ${method}`);
        return result;
      } },
      sessionSpawnDirectTargetTransport: {
        machineId: target.machineId,
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
        prepare: async () => preparedDirectory,
        spawnedSession: {
          spawn: async request => {
            recordLaunch(request);
            return { type: 'success', sessionId: 'assigned-issue-fix', sessionCreationOutcome: {
              disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
            } };
          },
          resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
        },
      },
    });
    const taskRows = new Map<string, AccountJsonKvRow>();
    const readTaskRow = (key: string) => taskRows.get(key) ?? { key, value: null, version: -1 };
    const taskPort: AccountJsonKvCollectionPort = {
      read: async key => readTaskRow(key),
      list: async prefix => [...taskRows.values()].filter(row => row.key.startsWith(prefix)),
      mutate: async mutations => {
        const errors = mutations.map(row => readTaskRow(row.key)).filter((row, i) => row.version !== mutations[i]!.version);
        if (errors.length > 0) return { success: false, errors };
        const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
        for (const row of results) taskRows.set(row.key, row);
        return { success: true, results };
      },
    };
    let handlerError: string | undefined;
    let handlerResult: unknown;
    const actionCalls: unknown[] = [];
    const artifactId = 'assigned-issue-fix-approval';
    const questions: TargetActionApprovalRequestV1[] = [];
    let stored: TargetActionApprovalRequestV1 | null = null;
    const nested = createActionExecutor({
      ...nestedHost.deps,
      sessionSendMessage: async input => {
        fixInputs.push(input);
        return { status: 'accepted', localId: 'fix-input' };
      },
      readSessionMachineId: async () => target.machineId,
    });
    const { collections, control } = createTestkitCorpusCollections();
    const instance = { v: 1, instance: { source, sourceInstanceId }, localInstanceKey: repository.repository,
      configuration: { v: 1, token: 'repo-77' }, binding: { purpose: 'github-source', source: 'native',
        service: { pluginId: GITHUB_MANIFEST.id, localId: 'github' } } };
    control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: `a${'0'.repeat(42)}`,
      sourceQualifiedId: `${source.pluginId}/${source.localId}`, lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
      configuredAtMs: 1, configured: instance }));
    const savedActions = await readTriageActionsForSurface({ v: 1 },
      { catalog: createTestkitAccountKv().catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) });
    const manifest = PluginPortableReleaseManifestV1Schema.parse(TRIAGE_MANIFEST);
    const occurrenceId = createPluginRuntimeOccurrenceId(manifest.id);
    const definitions = createTargetActionInvocationRegistry({
      actions: [{
        pluginId: manifest.id, pluginVersion: manifest.version, localId: declaration.id, occurrenceId,
        sourceCustody: { kind: 'development', registeredRootId: manifest.id },
        definition: declaration, handler: async (input, context) => {
          try {
            const result = await registeredTriageActionHandler(declaration.id)(input, createAccountInvocationContext(context, { serverId, accountId }));
            handlerResult = result;
            return result;
          }
          catch (error) {
            handlerError = error instanceof Error ? error.stack : String(error);
            throw error;
          }
        },
      }],
      readCurrentPluginOccurrenceId: pluginId => pluginId === manifest.id ? occurrenceId : null,
      readMachineLocalDatabaseAgentLevel: async () => undefined,
      resolveAuthorizationFacts: ({ occurrenceId }) => ({
        generation: { targetGeneration: occurrenceId, appliedGeneration: occurrenceId, desiredGeneration: occurrenceId },
        resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
      }),
      resolveHostBinding: async action => ({
        action, serviceBinding: createUnavailablePluginInvocationServiceBinding(action.occurrenceId, 'triage-test-binding'),
      }),
      createServices: seed => {
        expect(seed.admittedRequesterAccountId).toBe(accountId);
        const actions = createPluginInvocationActionsService({ seed,
          actionExecutor: { ...nested, execute: (actionId, input, context) =>
            nested.execute(actionId, input, nestedHost.resolveContext(context, actionId)),
          },
          async invokeContributedAction() { throw new Error('The Fix launches a built-in Session Action'); },
        });
        const pluginContext = {
          signal: seed.signal, caller: seed.caller, accountScope: { serverId, accountId },
          services: {
            storage: { account: { collection: ({ id }: { id: string }) => id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID
              ? collections.sourceInstances : id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks : collections.userMarks } },
            targetedContributions: { observeForSelf: () => ({
              readCurrent: async () => ({ contributions: [{
                contributor: { pluginId: source.pluginId, contributionId: source.localId },
                descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1, operations: { get: {} },
              }] }), dispose() {},
            }) },
            actions: {
              async executeAdmittedTargetedOperation(_operation: unknown, operand: unknown) {
                expect(operand).toMatchObject({ instance, localRef });
                return { kind: 'present', localRef, repository,
                  locator: { v: 1, webUrl: 'https://github.com/octo/private-repo/issues/26' },
                  snapshot: { v: 1, title: 'Private issue', scopeLabel: repository.repository,
                    state: { presentation: 'active', nativeLabel: 'Open' }, facts: [] },
                  viewer: { involvement: [] },
                };
              },
              async execute(ref: string | { pluginId: string; localId: string }, value: JsonValue, options?: unknown) {
                if (typeof ref !== 'string') {
                  if (ref.localId === 'actions/read-v1') return { ...savedActions, actions: savedActions.actions.map(item => ({ ...item, profileId })) };
                  return registeredTriageActionHandler(ref.localId)(value, pluginContext);
                }
                actionCalls.push(ref);
                if (ref === 'projects.list') return { items: [{ projectKey: { id: 'private-repo' }, serverId,
                  machineId: target.machineId, rootPath: workspace.directory, reachable: true, forge: repository,
                  worktrees: [{ path: workspace.directory, branch: 'main', isMain: true, isCurrent: true }] }], truncated: false };
                if (ref === 'agents.backends.list') return { defaultTargetKey: otherEngine, items: [{ targetKey: otherEngine,
                  agentTarget: otherAgentTarget, label: 'Claude', enabled: true }] };
                if (ref === 'sessions.spawn.profiles.list') return { items: [{ id: profileId, name: profile.name,
                  preferredAgentTargetKey: otherEngine, placement: { fixed: target, directoryIntent: { kind: 'path', path: workspace.directory } },
                  checkout: 'reuse_workspace' }], coverage: 'complete' };
                if (ref === 'tasks.internal.create') return executeInternalTaskAction({
                  actionId: ref, input: value, scope: { serverId, accountId }, port: taskPort,
                  requireCurrent() {}, createId: () => 'assigned-task',
                });
                if (ref !== 'session.spawn_new' && ref !== 'session.message.send') throw new Error(`Unexpected Action: ${ref}`);
                try {
                  const result = await actions.execute(ref, value as Parameters<typeof actions.execute<typeof ref>>[1],
                    options as Parameters<typeof actions.execute<typeof ref>>[2]);
                  actionCalls.push({ ref, result });
                  return result;
                } catch (error) {
                  actionCalls.push({ ref, error: error instanceof Error ? error.message : String(error), details: error });
                  throw error;
                }
              },
            },
          },
        } as unknown as PluginInvocationContext;
        return pluginContext.services;
      },
    });
    const loadedPlugin = {
      pluginId: manifest.id,
      pluginRootPath: `/plugins/${manifest.id}`,
      manifestPath: `/plugins/${manifest.id}/.happier-plugin/plugin.json`,
      daemonEntryPath: `/plugins/${manifest.id}/daemon.mjs`,
      devDaemonEntryPath: null,
      sourceSpec: { kind: 'path', locator: `/plugins/${manifest.id}`, trustPolicy: 'local_trusted', installPolicy: 'link' },
      manifest: normalizePluginManifestV2(manifest),
    } satisfies LoadedPlugin;
    const normalized = buildPluginContributionRegistry({ loadedPlugins: [loadedPlugin] });
    const contributes = createResolvedContributionRegistry({
      actions: normalized.actions.map(entry => ({ ...entry, provenance: 'external', source: { kind: entry.sourceSpec.kind } })),
    });
    const baseRuntime = createExternalActionRuntime();
    const registry = {
      ...baseRuntime, executionRealm: 'account' as const, contributes, declarationContributes: contributes,
      targetActionInvocations: { ...baseRuntime.targetActionInvocations, ...definitions },
      readPluginOccurrenceId: (pluginId: string) => pluginId === manifest.id ? occurrenceId : null,
      resolveCurrentPluginExecutionOrigin: async (pluginId: string) => PluginMachineMaterializationExecutionOriginV1Schema.parse({
        serverIdentityId, materializationRef: { pluginId, machineId: target.machineId, materializationId: 'triage-test-installation' },
      }),
      resolveCurrentPluginApprovalReplayPlacement: async () => target,
    };
    onTestFinished(async () => { definitions.dispose(); await baseRuntime.dispose(); });
    const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
      registry, source: 'active', durableRevision: 1, release: async () => {},
    });
    const read = async (id: string) => id === artifactId ? stored : null;
    const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
      read,
      create: async request => {
        questions.push(request);
        stored = TargetActionApprovalRequestV1Schema.parse(request);
        question.resolve();
        return { artifactId };
      },
    });
    const accountCurrentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const policy = { authority: 'account_automation', approvalProfileSource: 'trigger', approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } as const;
    const retained = origin === 'direct' ? await accepted(starter.definition,
      resolveAutomationWorkflowOccurrenceSeed({
        automationId, cause, openedEvidence: occurrence.payload, matchedPluginEvent: occurrence,
      }), false, false, {
        contributedActions: [actionDefinition], admission: { kind: 'trigger', workDepth: 0,
          eventOccurrence: { event: occurrence.eventRef, payload: occurrence.payload },
          admitLeaf: async () => { throw new Error('The starter has no Agent step'); },
        },
      }) : undefined;
    const acceptedEnvelope = retained ? serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: { ...retained, origin: {
        kind: 'direct', actionPolicy: policy,
        actionRequestAttributionV1: {
          requestRef: 'agent-rerun', requester: { serverId: serverIdentityId, accountId },
          persona: { serverId: serverIdentityId, sessionId: 'requesting-agent-session' }, origin: null,
        },
      } },
    })) : undefined;
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId: target.machineId,
      origin: origin === 'direct' ? { kind: 'direct' } : { kind: 'automation', automationId, cause },
      state: 'claimed', ...(acceptedEnvelope ? { acceptedEnvelope } : {}) });
    const list = () => [actionDefinition];
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: list, readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
      invokeContributedAction: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease, requestCurrentIntent }),
      approvalsGet: ({ artifactId }) => read(artifactId),
      targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({
        credentials: requester, acquireRuntimeRegistryLease,
        isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
          accountId, machineId: target.machineId, serverId,
          resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: target.machineId, serverIdentityId }),
          resolveTarget: createDaemonExternalActionTargetResolver({ credentials: requester }),
          isAccountCurrent: async () => true,
          isAutomationRunCurrent: () => true,
          listAccountApiTokens: async () => { throw new Error('Native requester has no API token'); },
          isPluginInstalled: async pluginId => pluginId === manifest.id,
          readWorkflowActionAdmission: createWorkflowActionAdmissionReader({ nativeAccountId: accountId, storage,
            resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }) }),
        }),
        targetActionApprovals: {
          targetActionApprovalsGet: ({ artifactId }) => read(artifactId),
          targetActionApprovalsUpdate: async ({ request }) => {
            stored = TargetActionApprovalRequestV1Schema.parse(request);
            if (stored.status === 'executed' || stored.status === 'failed' || stored.status === 'rejected' || stored.status === 'outcome_unknown') {
              settled.resolve(stored);
            }
            return { ok: true };
          },
        },
      }),
    });
    const action = { executor, buildContext: async (params: Parameters<typeof buildWorkflowActionContext>[0]) => ({ ...buildWorkflowActionContext(params),
      serverId, serverIdentityId, runtimeAccountId: accountId,
      externalActionTarget: { kind: 'machine' as const, machineId: target.machineId,
        project: { machineId: target.machineId, directory: workspace.directory } } }),
      observeApproval: async () => {
        held.resolve();
        const receipt = await settled.promise;
        return receipt.execution?.ok ? { ok: true as const, result: receipt.execution.result } :
          { ok: false as const, errorCode: receipt.execution?.errorCode ?? 'approval_rejected', error: receipt.execution?.error ?? 'approval_rejected' };
      },
      observeRun: async () => { throw new Error('Triage starts a Session'); } };
    const coordinate = createProductionWorkflowRunCoordinator({
      token: requester.token, accountId, machineId: target.machineId, storage, onCommittedTransition: () => {},
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true, workspaceTarget: { project: workspace } }),
      workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
      resolveMaterializationHost: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => id === actionDefinition.id ? freezeWorkflowActionContractV1(actionDefinition) : null,
      }, admitLeaf: async () => { throw new Error('The starter has no Agent step'); } }),
      execution: { credentials: installed, serverId, serverIdentityId, action,
        machineAdmissionTransport: async () => { throw new Error('The contributed Action owns a separate launch'); },
        resolveExistingSessionConversation: async () => null,
        detachedRun: { actionExecutor: executor, buildActionContext: action.buildContext },
      },
    });
    const journey = inHome(() => coordinate({ runId, attempt: 0, expectedRevision: 0,
      accountCurrentness, ...(origin === 'direct' ? { acceptedEnvelope } : {
        automationId, causeWorkDepth: 0, automationCause: cause,
        automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: occurrence }),
        triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent',
            eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId },
          definition: { v: 1, sourceInstanceId, displayLabel: 'GitHub assignment', filter: null,
            maximumObservationAgeMs: 60_000, sourceConfig: {}, defaultApprovalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
        })),
        definitionEnvelope: JSON.stringify({ t: 'plain', v: { inlineDefinition: starter.definition, approvalProfileId: 'builtin:full-trust',
          workspace: { directory: workspace.directory }, executionTarget: { kind: 'session' } } }),
      }),
    }));
    await Promise.race([Promise.all([question.promise, held.promise]), journey.then(result => {
      throw new Error(`The Run ended without a pending Fix question: ${JSON.stringify(result)}`);
    })]);
    expect(questions).toHaveLength(1);
    expect(stored).toMatchObject({ status: 'open', qualifiedActionId: actionDefinition.id, executionOriginV1: { accountId } });
    expect(launches).toEqual([]);
    const replay = await inHome(() => executor.execute('approval.request.decide',
      { artifactId, decision },
      { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId }));
    expect(replay, JSON.stringify({ replay, launches, fixInputs, handlerError, handlerResult, actionCalls })).toMatchObject({ ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' } });
    const finished = await journey;
    expect(questions).toHaveLength(1);
    if (decision === 'approve') {
      expect(launches).toEqual([expect.objectContaining({ permissionMode: 'default', workspaceWrites: 'ask' })]);
      expect(fixInputs).toEqual([expect.objectContaining({ sessionId: 'assigned-issue-fix', message: expect.stringMatching(/fix/i) })]);
      expect(finished).toMatchObject({ state: 'succeeded' });
    } else {
      expect(launches).toEqual([]);
      expect(fixInputs).toEqual([]);
    }
  });

  it('reads Inbox decisions and exact Session helpers after pressing Run on a private morning brief', async () => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'morning-digest')!;
    const leads = ['project-one-lead', 'project-two-lead'];
    const accountId = 'brief-owner';
    const appShellAction = vi.fn<NonNullable<ActionExecutorDeps['appShellAction']>>(async () => ({
      status: 'decisions', sources: leads.map(sessionId => ({ sessionId, status: 'read', rows: [] })),
    }));
    const sessionList = vi.fn<NonNullable<ActionExecutorDeps['sessionList']>>(async () => ({
      view: 'awareness', projectionVersion: 1, sessions: [], nextCursor: null,
      hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    }));
    const h = harness({ accountId, appShellAction, sessionList });
    const runId = '00000000-0000-4000-8000-000000000ec3';
    const requestId = 'press-morning-brief';
    const target = { kind: 'machine', machineId: workspace.machineId,
      project: { machineId: workspace.machineId, directory: workspace.directory } } as const;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
      binding: { serverIdentityId: 'home', accountId, custodianAccountId: accountId,
        authentication: { kind: 'account', tokenEpoch: 0 }, machineId: target.machineId, installationId: 'installation',
        requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
        target, admittedMachineRole: 'manage', actionId: WORKFLOW_RUN_START_ACTION_ID_V1 } });
    const start = await h.executeAction(WORKFLOW_RUN_START_ACTION_ID_V1, {
      runId, source: { kind: 'inline', definition: starter.definition },
      inputs: { leads: leads.map(sessionId => ({ serverId: 'home', sessionId })) },
    }, { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', actionCaller: { kind: 'host' },
      runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home', actionRequestId: requestId,
      externalActionTarget: target, externalActionContinuation: true,
      externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
        accountId, serverId: 'home', accountEncryptionMode: 'plain',
        projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null,
          randomBytes: () => { throw new Error('Plain Account needs no keys'); } }),
        isCurrent: async () => true, readArtifact: async () => null,
      } },
    });
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    expect(h.openRetainedSnapshot(runId).origin).toMatchObject({
      kind: 'direct', authenticatedStarterV1: { requester: { accountId, serverId: 'home' } }, actionPolicy: { surface: 'ui' },
    });
    await expect(h.runRetained(runId)).resolves.toMatchObject({ state: 'succeeded' });
    const steps = h.store.list().filter(row => row.blockId === 'decisions' || row.blockId === 'helpers');
    const failures = JSON.stringify(steps.map(({ blockId, lifecycle, reason }) => ({ blockId, lifecycle, reason })));
    expect.soft(steps.filter(row => row.blockId === 'decisions').at(-1), failures).toMatchObject({ lifecycle: 'completed' });
    expect.soft(steps.filter(row => row.blockId === 'helpers' && row.lifecycle === 'completed'), failures).toHaveLength(leads.length);
    expect(appShellAction.mock.calls.map(([request]) => request.input))
      .toEqual([{ projection: 'decisions', sources: leads }]);
    expect(sessionList.mock.calls.map(([request]) => request.query?.underSessionId)).toEqual(leads);
    expect(h.launches).toEqual([]);
  });

  it.each([2, 20])('approves exact reads of %s chosen leads and retains the brief without waking them', async count => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'morning-digest')!;
    const leads = Array.from({ length: count }, (_, index) => `project-${index % 2}-lead-${index}`);
    const selectedSessions = leads.map(sessionId => ({ serverId: 'home', sessionId }));
    const { steps } = await readWorkflowTriggerActionConsent({ definition: starter.definition,
      project: workspace, context: { inputs: { leads: selectedSessions } }, triggerId: 'digest',
      resolveWorkflow: async () => { throw new Error('Unexpected child Workflow'); } });
    expect(steps.filter(step => step.actionId === 'session.activity.get').map(step => step.input)).toEqual([
      ...leads.map(sessionId => ({ sessionId, view: 'awareness' })),
      ...leads.map(sessionId => ({ sessionId, view: 'recap' })),
    ]);
    expect(steps.filter(step => step.actionId === 'session.list').map(step => step.input))
      .toEqual(leads.map(underSessionId => ({ underSessionId, view: 'awareness' })));
    expect(steps.filter(step => step.actionId === 'workflow.run.list').map(step => step.input))
      .toEqual(leads.map(underSessionId => ({ underSessionId })));
    expect(steps.find(step => step.actionId === 'artifact.list')?.input).toEqual({ returned: { sessionIds: leads } });
    expect(steps.find(step => step.actionId === 'inbox.get')?.input).toEqual({ projection: 'decisions', sources: leads });
    const readActivity = vi.fn<NonNullable<ActionExecutorDeps['sessionActivityGet']>>(async ({ sessionId, view }) => {
      if (sessionId === leads[1]) return { ok: false, errorCode: 'session_not_found', error: 'session_not_found' };
      if (view === 'recap') return { view: 'recap', sessionId, status: 'empty', recap: null };
      return projectSessionAwarenessV1({ sessionId, nowMs: 40, lifecycle: {},
        runtime: { active: false, presence: 'offline' }, pending: {}, content: { mode: 'plain' },
        currentness: { lifecycle: 'observed', runtime: 'observed', pending: 'observed' } });
    });
    const h = harness({ sessionActivityGet: readActivity });
    const run = await h.run(starter.definition, { leads: selectedSessions }, false, 'morning-brief');
    expect(run.finalOutput).toMatchObject([
      { index: 0, status: 'completed', results: { awareness: { sessionId: leads[0], runtime: 'offline' },
        recap: { sessionId: leads[0], status: 'empty' } } },
      { index: 1, status: 'completed', results: {} },
      ...leads.slice(2).map((sessionId, index) => ({ index: index + 2, status: 'completed',
        results: { awareness: { sessionId, runtime: 'offline' }, recap: { sessionId, status: 'empty' } } })),
    ]);
    expect(readActivity.mock.calls.map(([request]) => [request.sessionId, request.view, request.peerWakeVersion]))
      .toEqual(leads.flatMap(sessionId => [[sessionId, 'awareness', undefined], [sessionId, 'recap', undefined]]));
    expect(h.launches).toEqual([]);
  });
  it('works both free Tasks in a job once and leaves the waiting Task alone', async () => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'work-through-a-job');
    if (!starter) throw new Error('Expected the job starter');
    const scope = { serverId: 'home', accountId: 'account' };
    const todos = [
      { id: 'job', title: 'Job', group: true },
      { id: 'phase', title: 'Phase', group: true, parentId: 'job' },
      { id: 'first', title: 'First free Task', parentId: 'phase' },
      { id: 'second', title: 'Second free Task', parentId: 'job' },
      { id: 'waiting', title: 'Waiting Task', parentId: 'phase', blockedBy: ['first'] },
    ].map(fields => createTodoItemV1(fields, 1));
    const rows = new Map<string, AccountJsonKvRow>(todos.map(todo => [
      `todo.${todo.id}`, { key: `todo.${todo.id}`, value: todo, version: 1 },
    ]));
    const read = (key: string) => rows.get(key) ?? { key, value: null, version: -1 };
    const port: AccountJsonKvCollectionPort = {
      read: async key => read(key),
      list: async prefix => [...rows.values()].filter(row => row.key.startsWith(prefix)),
      mutate: async mutations => {
        const errors = mutations.map(row => read(row.key)).filter((row, i) => row.version !== mutations[i]!.version);
        if (errors.length > 0) return { success: false, errors };
        const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
        for (const row of results) rows.set(row.key, row);
        return { success: true, results };
      },
    };
    const h = harness({
      workSessionId: 'job-work-session',
      originalCommittedRevision: 'a'.repeat(40),
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
        'tasks.internal.transition': ['agent'],
      } }),
      workspaceScm: {
        realizeWorktree: async () => ({ directory: '/fixture/job', checkoutRootPath: '/fixture/job', branchName: 'job' }),
        verifyRecordedWorkspace: async () => 'available',
      },
      internalTaskAction: async ({ actionId, input, claimant, context }) => executeInternalTaskAction({
        actionId, input, claimant, admittedTaskStart: context?.admittedTaskStart, scope, port, requireCurrent() {}, createId: () => 'unused',
      }),
      session: () => 'Work and checks finished',
      agentResult: 'Job summary',
    });
    const waiting = structuredClone(read('todo.waiting'));
    const inputs = { taskId: 'job', ownerAccountId: scope.accountId };
    await expect(h.run(starter.definition, inputs, false, 'job-first-start')).resolves.toMatchObject({ state: 'succeeded' });
    for (const id of ['first', 'second']) {
      expect(read(`todo.${id}`)).toMatchObject({ version: 3, value: {
        state: 'ready_for_review', report: 'Work and checks finished',
      } });
    }
    expect(read('todo.waiting')).toEqual(waiting);
    const afterFirstStart = structuredClone(rows);
    await expect(h.run(starter.definition, inputs, false, 'job-second-start')).resolves.toMatchObject({ state: 'succeeded' });
    expect(rows).toEqual(afterFirstStart);
    expect(h.sessionInputs.filter(input => input.stepId === 'work-task')).toHaveLength(2);
  });

  it('compiles the labelled queue with Task result posting enabled', async () => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'work-a-labelled-queue');
    if (!starter) throw new Error('Expected the labelled queue starter');
    await expect(accepted(starter.definition, { base: 'main', reviewEngine: engine, postResult: true }, false, false,
      { contributedActions: taskResultActionDefinitions() })).resolves.toMatchObject({ inputs: { postResult: true } });
  });

  it.each(['returned', 'ordinary blocker', 'missing ref', 'never returned', 'canceled predecessor', 'merged predecessor', 'reopened after merge', 'replay from Session start', 'foreign replay from Session start',
    'chosen branch', 'chosen default', 'returned without a branch, default chosen', 'returned without a branch, branch chosen',
    'reopened before choosing a branch', 'reopened before choosing the default', 'ordinary blocker with a choice', 'pause with a choice', 'resumed worker',
    'Session requester', 'ungranted Session requester'] as const)(
    'starts Workflow Task work from the saved plan with %s',
    (scenario) => withTempDir('happier-workflow-task-base-', async root => {
      const repository = join(root, 'repository');
      await mkdir(repository);
      runGit(repository, ['init', '--initial-branch=main']);
      runGit(repository, ['config', 'user.name', 'Workflow Test']);
      runGit(repository, ['config', 'user.email', 'workflow-test@example.invalid']);
      runGit(repository, ['commit', '--allow-empty', '-m', 'Project base']);
      const foreignReplay = scenario === 'foreign replay from Session start';
      const replays = scenario === 'replay from Session start' || foreignReplay;
      const reopenedAfterChooser = scenario === 'reopened before choosing a branch' || scenario === 'reopened before choosing the default';
      const reopened = reopenedAfterChooser || scenario === 'reopened after merge';
      const chooseBranch = scenario === 'chosen branch' || scenario === 'reopened before choosing a branch'
        || scenario === 'returned without a branch, branch chosen';
      const missingReturnedBranch = reopenedAfterChooser || scenario === 'returned without a branch, default chosen'
        || scenario === 'returned without a branch, branch chosen';
      let originalCommittedRevision = runGit(repository, ['rev-parse', 'HEAD']);
      const predecessorBranch = 'prepare-deployment';
      runGit(repository, ['checkout', '-b', predecessorBranch]);
      await writeFile(join(repository, 'predecessor.txt'), 'Only the predecessor committed this file.\n');
      runGit(repository, ['add', 'predecessor.txt']);
      runGit(repository, ['commit', '-m', 'Predecessor result']);
      const predecessorRevision = runGit(repository, ['rev-parse', 'HEAD']);
      runGit(repository, ['checkout', 'main']);
      const replacementBranch = 'replacement-base';
      if (chooseBranch) {
        runGit(repository, ['checkout', '-b', replacementBranch]);
        await writeFile(join(repository, 'replacement.txt'), 'The chosen base committed this file.\n');
        runGit(repository, ['add', 'replacement.txt']);
        runGit(repository, ['commit', '-m', 'Replacement base']);
        runGit(repository, ['checkout', 'main']);
      }

      const scope = { serverId: 'home', accountId: 'owner' };
      const rows = new Map<string, AccountJsonKvRow>();
      const read = (key: string) => rows.get(key) ?? { key, value: null, version: -1 };
      const port: AccountJsonKvCollectionPort = {
        read: async key => read(key),
        list: async prefix => [...rows.values()].filter(row => row.key.startsWith(prefix)),
        mutate: async mutations => {
          const errors = mutations.map(row => read(row.key)).filter((row, i) => row.version !== mutations[i]!.version);
          if (errors.length > 0) return { success: false, errors };
          const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
          for (const row of results) rows.set(row.key, row);
          return { success: true, results };
        },
      };
      const ownerAction = (actionId: 'tasks.internal.create' | 'tasks.internal.edit' | 'tasks.internal.read' | 'tasks.internal.transition', input: unknown,
        claimant?: { sessionId: string; runId?: string }) => executeInternalTaskAction({
        actionId, input, claimant, scope, port, requireCurrent() {}, createId: () => 'unused',
      });
      const plan = PlanOutputV1Schema.parse({
        runRef: { runId: 'deployment-plan', callId: 'plan-call', backendId: 'planner' },
        summary: 'Prepare and test the deployment', sections: [], generatedAtMs: 1,
        tasks: [
          { id: 'prepare', title: 'Prepare the deployment' },
          { id: 'build', title: 'Build on the preparation', blockedBy: ['prepare'], baseFromTaskId: 'prepare' },
          { id: 'verify', title: 'Verify the completed preparation', blockedBy: ['prepare'] },
        ],
      });
      const saved = InternalTaskPlanCreateAppliedSchema.parse(await ownerAction('tasks.internal.create', {
        plan: { source: { kind: 'plan_run', id: plan.runRef.runId }, sessionId: 'lead-session', tasks: plan.tasks },
      }));
      const lookup = (localId: string) => {
        const mapped = saved.tasks.find(({ planTaskId }) => planTaskId === localId);
        if (!mapped) throw new Error(`The plan did not save Task ${localId}`);
        return mapped.taskId;
      };
      const predecessorId = lookup('prepare');
      const ordinaryBlocker = scenario === 'ordinary blocker' || scenario === 'ordinary blocker with a choice';
      const targetId = lookup(ordinaryBlocker ? 'verify' : 'build');
      const predecessorRow = () => read(`todo.${predecessorId}`);
      if (scenario === 'pause with a choice') {
        expect(await ownerAction('tasks.internal.edit', { taskId: targetId,
          expectedVersion: read(`todo.${targetId}`).version, fields: { hold: { reason: 'Too early to deploy' } },
        })).toMatchObject({ status: 'applied' });
      }
      if (scenario !== 'never returned' && scenario !== 'pause with a choice') {
        const claimant = { sessionId: 'predecessor-worker', runId: 'predecessor-run' };
        expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
          expectedVersion: predecessorRow().version, state: 'started', claim: { kind: 'take' },
        }, claimant)).toMatchObject({ status: 'applied' });
        expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
          expectedVersion: predecessorRow().version, state: 'ready_for_review',
          claim: { kind: 'result', report: 'Preparation is ready', ...(missingReturnedBranch ? {} : { branch: predecessorBranch }) },
        }, claimant)).toMatchObject({ status: 'applied', todo: { state: 'ready_for_review' } });
        if (missingReturnedBranch) {
          expect(await ownerAction('tasks.internal.read', { taskId: targetId, start: {} })).toMatchObject({
            status: 'refused', reason: 'task_base_unavailable', baseUnavailable: {
              predecessor: { ownerAccountId: scope.accountId, taskId: predecessorId }, choices: ['branch', 'default'],
            },
          });
        } else {
          expect(predecessorRow().value).toHaveProperty('branch', predecessorBranch);
        }
        if (reopenedAfterChooser) {
          expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
            expectedVersion: predecessorRow().version, state: 'started', claim: {
              kind: 'take', replaceAttempt: claimant, attemptBinding: { sessionId: 'correction-worker' }, requestChanges: true,
            },
          })).toMatchObject({ status: 'applied', todo: { state: 'started' } });
          expect(await ownerAction('tasks.internal.read', { taskId: targetId, start: {} })).toEqual({
            status: 'refused', reason: 'blocker_not_terminal',
          });
        }
        if (scenario === 'merged predecessor' || scenario === 'reopened after merge') {
          runGit(repository, ['merge', '--squash', predecessorBranch]);
          runGit(repository, ['commit', '-m', 'Land the predecessor']);
          const mergeCommitSha = runGit(repository, ['rev-parse', 'HEAD']);
          runGit(repository, ['commit', '--allow-empty', '-m', 'Advance the project branch']);
          originalCommittedRevision = runGit(repository, ['rev-parse', 'HEAD']);
          const { key, version, value } = predecessorRow();
          expect(await port.mutate([{ key, version, value: {
            ...TodoItemV1Schema.parse(value), done: true, state: 'completed',
            handoff: { kind: 'mark_completed_on_merge', prRef: { url: 'https://example.invalid/pr/1' },
              taskId: predecessorId, attempt: claimant, mergeCommitSha },
          } }])).toMatchObject({ success: true });
          if (scenario === 'reopened after merge') {
            expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
              expectedVersion: predecessorRow().version, state: 'unstarted', requestChanges: true,
            })).toMatchObject({ status: 'applied', todo: { state: 'unstarted' } });
            expect(predecessorRow().value).toHaveProperty('handoff.mergeCommitSha', mergeCommitSha);
          }
        }
        if (scenario === 'missing ref' || scenario === 'chosen branch' || scenario === 'merged predecessor'
          || replays) runGit(repository, ['branch', '-D', predecessorBranch]);
        if (scenario === 'canceled predecessor') {
          expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
            expectedVersion: predecessorRow().version, state: 'canceled',
          })).toMatchObject({ status: 'applied' });
        }
      }

      const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'fix-an-incident');
      if (!starter) throw new Error('Expected the incident starter');
      const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: scope.serverId, projectSourceId: 'source' });
      const interruption = new AbortController();
      const workerDirectories: string[] = [];
      const taskActions: string[] = [];
      const workerBases: Array<ActionExecutorContext['sessionStartBaseProvenance']> = [];
      const ungranted = scenario === 'ungranted Session requester';
      const requester = ungranted || scenario === 'Session requester';
      const actorAccountId = ungranted ? 'ungranted-guest' : scope.accountId;
      const installedAccountId = requester ? 'installed-custodian' : scope.accountId;
      const unexpectedCrypto = () => { throw new Error('No encrypted Task content was admitted'); };
      const requireCurrent = () => {};
      const h = harness({
        accountId: installedAccountId,
        ...(requester ? { machineAdmission: { actorAccountId, custodianAccountId: installedAccountId,
          machineId: defaultWorkspace.machineId, installationId: '00000000-0000-4000-8000-000000000a13',
          role: 'manage', encryptionMode: 'plain' } } : {}),
        projectDirectory: repository,
        observeWorkerWorkspace: ({ directory }, base) => {
          workerDirectories.push(directory);
          workerBases.push(base);
        },
        onInvocationCommitted: row => {
          if (scenario === 'resumed worker' && row.blockId === 'acquire-work-session' && row.workspace?.descriptor && !row.execution) {
            interruption.abort();
          }
        },
        originalCommittedRevision,
        workspaceScm: createGitWorkflowWorkspaceTestDependencies(),
        workSessionId: 'incident-worker',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
          'tasks.internal.transition': ['agent'],
        } }),
        deploymentAction: async () => ({ ok: true, environment, targetLinks: [] }),
        internalTaskAction: async ({ actionId, input, claimant, context }) => {
          taskActions.push(actionId);
          if (requester) expect(context).toMatchObject({
            actionCaller: { kind: 'workflowRun', authorization: { principal: { kind: 'session', sessionId: 'requester-session' } } },
            machineAdmission: { actorAccountId, custodianAccountId: installedAccountId },
          });
          const accountId = context?.machineAdmission?.actorAccountId ?? installedAccountId;
          // The Home answers the exact requester-bound read without exposing the private Task.
          const resources = accountId === scope.accountId ? undefined : {
            accountId, requireCurrent,
            request: async () => ({ status: 404, body: { error: 'task_not_found' } }),
            crypto: { randomBytes: unexpectedCrypto, openAccount: unexpectedCrypto, sealAccount: unexpectedCrypto,
              openKey: unexpectedCrypto, open: unexpectedCrypto, seal: unexpectedCrypto },
          };
          return await executeInternalTaskAction({ actionId, input, claimant, admittedTaskStart: context?.admittedTaskStart,
            scope: { serverId: scope.serverId, accountId }, port, requireCurrent, createId: () => 'unused',
            ...(resources ? { resources } : {}) });
        },
        session: id => id === 'fix' ? { ready: false, branch: 'worker', title: 'Work in progress', body: 'Details' } : 'Findings',
      });
      const originDeclaration = TRIAGE_MANIFEST.contributes.actions.find(
        action => action.id === TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1,
      );
      if (!originDeclaration) throw new Error('Expected the Task origin Action');
      const choice: InternalTaskStartChoiceV1 | undefined = chooseBranch ? { kind: 'branch', ref: replacementBranch }
        : scenario === 'chosen default' || scenario === 'returned without a branch, default chosen' || reopened
          || scenario === 'ordinary blocker with a choice' || scenario === 'pause with a choice'
          ? { kind: 'default' } : undefined;
      const definition: WorkflowDefinitionV1 = choice ? { ...starter.definition, blocks: starter.definition.blocks.map(block =>
        block.kind === 'action' && block.actionId === 'tasks.internal.read'
          ? { ...block, input: { ...block.input, start: { kind: 'literal', value: { base: choice } } } } : block),
      } : starter.definition;
      const snapshot = await accepted(definition, { taskId: targetId, ownerAccountId: scope.accountId,
        environment: { serverId: scope.serverId, environmentId: environment.id }, base: 'main', reviewEngine: engine,
      }, false, false, {
        ...(requester ? { authorization: { principal: { kind: 'session', sessionId: 'requester-session' } } } : {}),
        contributedActions: [projectDaemonContributedActionDefinition(TRIAGE_MANIFEST, originDeclaration), ...taskResultActionDefinitions()],
      });
      const before = runGit(repository, ['worktree', 'list', '--porcelain']);
      const originalTask = read(`todo.${targetId}`);
      const sourceRunId = 'c0c01212-9bc5-4efe-a8ed-b8ff8a399914';
      const start = () => h.runAccepted(snapshot, false, sourceRunId, interruption.signal);
      let outcome: Awaited<ReturnType<typeof start>>;
      if (scenario === 'resumed worker') {
        await expect(start()).rejects.toThrow('runtime_interrupted');
        expect(workerDirectories).toEqual([]);
        expect(taskActions).toEqual(['tasks.internal.read']);
        expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
          expectedVersion: predecessorRow().version, state: 'canceled',
        })).toMatchObject({ status: 'applied' });
        outcome = await h.runRetained(sourceRunId);
      } else if (replays) {
        await expect(start()).resolves.toMatchObject({ state: 'interrupted', reason: 'task_base_unavailable' });
        const cut = h.store.list().find(row => row.blockId === 'acquire-work-session')!;
        expect(cut).toMatchObject({ reason: 'task_base_unavailable' });
        const root = workflowInvocationKey({ runId: sourceRunId, blockId: '$root', scope: [], attempt: 0 });
        const facts = await Promise.all([...new Set([root, ...h.store.list().map(row => row.recordId)])].map(async id => {
          const { index, progress } = (await h.store.readInvocationBindingRow(id))!;
          const { attempt, blockKind, invocationPath, frame, container, result } = progress;
          return { index, progress: { attempt, blockKind, invocationPath,
            ...(frame === undefined ? {} : { frame }),
            ...(container === undefined || index.id === cut.recordId ? {} : { container }),
            ...(result === undefined || index.lifecycle !== 'completed' ? {} : { result }),
          } };
        }));
        runGit(repository, ['branch', predecessorBranch, predecessorRevision]);
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        const nextRunId = 'd47661d6-e1fd-482b-8fa4-9da4683ef74a';
        outcome = await h.runAccepted({ ...snapshot,
          origin: { kind: 'direct', authenticatedStarterV1: {
            requestRef: 'restart-task-work',
            requester: { serverId: 'stack_main__id_default', accountId: foreignReplay ? 'other-account' : scope.accountId },
          } },
          executionSeed: { kind: 'replay', fromOccurrencePath: cut.path,
          source: { seededFromRunId: sourceRunId, sourceAttemptId: cut.recordId, definition: snapshot.authoredDefinition,
            frozenChildren: snapshot.frozenChildren, inputs: snapshot.inputs, facts },
          },
        }, false, nextRunId);
        if (foreignReplay) {
          expect(outcome).toMatchObject({ state: 'interrupted', reason: 'source_workspace_unavailable' });
          expect(workerDirectories).toEqual([]);
          expect(runGit(repository, ['worktree', 'list', '--porcelain'])).toBe(before);
          expect(taskActions).toEqual(['tasks.internal.read']);
          return;
        }
      } else {
        outcome = await start();
      }
      const worktrees = runGit(repository, ['worktree', 'list', '--porcelain']);
      expect.soft(taskActions.filter(actionId => actionId === 'tasks.internal.read')).toHaveLength(1);
      if (ordinaryBlocker || scenario === 'missing ref' || scenario === 'never returned'
        || scenario === 'canceled predecessor' || scenario === 'pause with a choice' || reopened || ungranted) {
        expect.soft(workerDirectories, JSON.stringify(outcome)).toEqual([]);
        expect.soft(worktrees).toBe(before);
        expect.soft(h.sessionInputs).toEqual([]);
        expect(taskActions).toEqual(['tasks.internal.read']);
        expect(read(`todo.${targetId}`)).toEqual(originalTask);
        if (scenario === 'missing ref' || scenario === 'canceled predecessor') {
          const refusalRow = h.store.list().find(row => row.blockId === (
            scenario === 'missing ref' ? 'acquire-work-session' : 'read-task'
          ));
          expect(refusalRow).toMatchObject({ reason: 'task_base_unavailable', result: {
            status: 'refused', reason: 'task_base_unavailable',
            baseUnavailable: { predecessor: { ownerAccountId: scope.accountId, taskId: predecessorId }, choices: ['branch', 'default'] },
          } });
        } else {
          const reason = ungranted ? 'task_not_found'
            : ordinaryBlocker || reopened || scenario === 'never returned' ? 'blocker_not_terminal' : 'on_hold';
          expect(h.store.list().find(row => row.blockId === 'read-task')).toMatchObject({
            reason, result: { status: 'refused', reason },
          });
        }
        return;
      }
      const newWorktrees = worktrees.split('\n').filter(line => line.startsWith('worktree ') && !before.includes(line));
      expect(newWorktrees, JSON.stringify(outcome)).toHaveLength(1);
      const workerDirectory = newWorktrees[0]!.slice('worktree '.length);
      expect(workerDirectories).toEqual([workerDirectory]);
      expect(h.store.list().find(row => row.blockId === 'take-task')?.result).toMatchObject({ status: 'applied', scope });
      const usesProjectBranch = scenario === 'merged predecessor';
      expect(workerBases).toEqual([usesProjectBranch ? undefined
        : choice?.kind === 'default' ? 'project' : choice?.kind === 'branch' ? 'composer' : 'predecessor']);
      if (choice?.kind === 'default' || usesProjectBranch) {
        expect(runGit(workerDirectory, ['rev-parse', 'HEAD'])).toBe(originalCommittedRevision);
      } else if (choice?.kind === 'branch') {
        await expect(readFile(join(workerDirectory, 'replacement.txt'), 'utf8')).resolves.toBe('The chosen base committed this file.\n');
      } else {
        await expect(readFile(join(workerDirectory, 'predecessor.txt'), 'utf8')).resolves.toBe('Only the predecessor committed this file.\n');
      }
    }),
  );

  it.each<{
    ready: boolean; linked: boolean; environmentRefused: boolean; restart: boolean;
    posting?: 'default' | 'off' | 'no-links' | 'unavailable' | 'other-provider' | 'refused-settlement' | 'applied' | 'failed' | 'uncertain';
  }>([
    { ready: false, linked: true, environmentRefused: false, restart: false },
    { ready: true, linked: false, environmentRefused: false, restart: false },
    { ready: true, linked: true, environmentRefused: false, restart: false },
    { ready: true, linked: true, environmentRefused: false, restart: true },
    { ready: true, linked: true, environmentRefused: true, restart: false },
    ...(['default', 'off', 'no-links', 'unavailable', 'other-provider', 'refused-settlement', 'applied', 'failed', 'uncertain'] as const)
      .map(posting => ({ ready: true, linked: posting !== 'applied', environmentRefused: false, restart: false, posting })),
  ])('handles an incident Task with ready=$ready, linked issue=$linked, Environment refusal=$environmentRefused, restart=$restart, posts Task result=$posting',
    async ({ ready, linked, environmentRefused, restart, posting }) => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'fix-an-incident');
    if (!starter) throw new Error('Expected the incident starter');
    const transitions: ReturnType<typeof InternalTaskTransitionInputSchema.parse>[] = [];
    const transcriptReads: string[] = [];
    const watches: unknown[] = [];
    const workSessionId = 'incident-work-session';
    const workMarker = 'The work Session found a stale deployment.';
    const otherMarker = 'The other Session was preparing release notes.';
    const interruption = new AbortController();
    const scope = { serverId: 'home', accountId: 'owner' };
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: scope.serverId, projectSourceId: 'source' });
    const taskEntry = { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task',
      collisionScope: 'account:owner', entryId: 'incident' };
    const declaration = TRIAGE_MANIFEST.contributes.actions.find(action => action.id === TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1);
    if (!declaration) throw new Error('Expected the Task origin Action');
    const originAction = projectDaemonContributedActionDefinition(TRIAGE_MANIFEST, declaration);
    const declarations = [originAction, ...taskResultActionDefinitions()];
    const taskLinks = posting === undefined || posting === 'no-links' ? []
      : [{ url: 'https://example.test/not-a-conversation' }, { url: 'https://github.com/octo/repo/issues/42', title: 'Original issue' }];
    const source = { pluginId: posting === 'other-provider' ? 'happier.scm.forge.gitlab' : GITHUB_MANIFEST.id, localId: 'github-forge' };
    const sourceInstance = { source, sourceInstanceId: '00000000-0000-4000-8000-000000000033' };
    const localRef = { kindId: 'issue', collisionScope: 'github:42', entryId: '42' };
    const locator = { v: 1, routingToken: 'octo/repo' };
    const instance = { v: 1, instance: sourceInstance, localInstanceKey: 'octo/repo',
      configuration: { v: 1, token: 'repo-42' }, binding: { purpose: 'github-source', source: 'native',
        service: { pluginId: GITHUB_MANIFEST.id, localId: 'github' } } };
    const postingActions: { id: string; input: unknown }[] = [];
    const failure = { class: 'permission', code: 'github_request_denied' };
    const task = (version: number, state: 'unstarted' | 'started' | 'ready_for_review') =>
      InternalTaskSnapshotSchema.parse({ id: 'incident', title: 'The incident Task',
        done: false, createdAt: 1, updatedAt: 1, version, state, links: taskLinks });
    const h = harness({
      workSessionId,
      onInvocationCommitted: row => {
        if (restart && row.blockId === 'investigate' && row.lifecycle === 'completed') interruption.abort();
      },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
        'tasks.internal.transition': ['agent'], 'scm.remote.push': ['agent'],
        'scm.pullRequest.openOrReuse': ['agent'], 'workflow.trigger.add': ['agent'],
        [GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1]: ['agent'],
      } }),
      originalCommittedRevision: 'a'.repeat(40),
      checks: ['Findings'],
      deploymentAction: async (id, input) => {
        expect(id).toBe(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1);
        expect(input).toMatchObject({ serverId: scope.serverId, environmentId: environment.id });
        return environmentRefused ? { ok: false, error: 'deployment_access_denied' }
          : { ok: true, environment, targetLinks: [] };
      },
      contributedActions: declarations,
      invokeContributedAction: async ({ action, input }) => {
        const id = `${action.pluginId}/actions/${action.localId}`;
        if (id !== originAction.id) {
          expect(transitions.at(-1)?.claim?.kind).toBe('result');
          postingActions.push({ id, input });
          if (id === TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1) return { ok: true, result: posting === 'unavailable'
            ? { kind: 'unavailable', code: 'sourceUnavailable', remedy: 'Connect a source' }
            : { kind: 'resolved', sourceInstance, entryRef: { source, ...localRef }, locator } };
          if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_ID_V1) return { ok: true, result: { kind: 'read', instance, linkedSessions: [] } };
          if (id === GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1) {
            if (posting === 'failed' || posting === 'uncertain') return { ok: true, result: { kind: posting, failure } };
            return { ok: true, result: { kind: 'applied', effect: 'changed', comment: { id: 'comment-id', body: 'posted' } } };
          }
          throw new Error(`Unexpected contributed Action: ${id}`);
        }
        expect(input).toEqual({ v: 1, entryRef: taskEntry });
        return { ok: true, result: { v: 1, originError: linked ? {
          entryRef: { source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, kindId: 'error-issue',
            collisionScope: 'fixture', entryId: 'sentry-issue' },
          display: { title: 'Broken build', scopeLabel: 'Application' },
        } : null } };
      },
      workspaceScm: {
        realizeWorktree: async () => ({ directory: '/worktrees/fix', checkoutRootPath: '/worktrees/fix', branchName: 'feature' }),
        verifyRecordedWorkspace: async () => 'available',
      },
      internalTaskAction: async ({ actionId, input }) => {
        if (actionId === 'tasks.internal.read') return { status: 'applied', scope, todo: task(17, 'unstarted'),
          start: { task: { ownerAccountId: scope.accountId, taskId: task(17, 'unstarted').id }, scope, version: 17,
            base: { source: 'project' } },
        };
        if (actionId !== 'tasks.internal.transition') throw new Error(`Unexpected Task Action: ${actionId}`);
        const transition = InternalTaskTransitionInputSchema.parse(input);
        transitions.push(transition);
        if (posting === 'refused-settlement' && transition.claim?.kind === 'result') {
          return { status: 'refused', reason: 'task_claim_conflict' };
        }
        return { status: 'applied', scope, todo: task(17 + transitions.length,
          transition.state === 'started' ? 'started' : ready ? 'ready_for_review' : 'unstarted') };
      },
      sessionTranscriptGet: async ({ sessionId }) => {
        transcriptReads.push(sessionId);
        return { ok: true, sessionId, items: [{ id: 'm1', createdAt: 1, kind: 'text',
          semanticRole: 'assistant', role: 'assistant', text: sessionId === workSessionId ? workMarker : otherMarker }],
          nextCursor: null, hasMore: false,
          diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 } };
      },
      session: id => id === 'fix' ? { ready, branch: 'feature', title: 'Fix the incident', body: 'Details' } : 'Findings',
      workflowAction: async ({ actionId, input }) => {
        if (actionId !== 'workflow.trigger.add') throw new Error(`Unexpected Workflow Action: ${actionId}`);
        watches.push(input);
        return { set: { automationId: 'origin-automation', revision: 1, enabled: true, health: 'available', triggers: [] } };
      },
    });

    const snapshot = await accepted(starter.definition, { taskId: 'incident', ownerAccountId: 'owner', taskEntry,
      environment: { serverId: scope.serverId, environmentId: environment.id },
      base: 'main', reviewEngine: engine, ...(posting !== undefined && posting !== 'default'
        ? { postResult: posting !== 'off' } : {}) }, false, false, { contributedActions: declarations });
    const start = () => h.runAccepted(snapshot, false, 'builtin-run', interruption.signal);
    if (restart) {
      await expect(start()).rejects.toThrow('runtime_interrupted');
      expect(h.sessionInputs).toContainEqual(expect.objectContaining({ stepId: 'investigate', sessionId: workSessionId }));
      expect(transcriptReads).toEqual([]);
      expect(watches).toEqual([]);
    }
    const result = restart ? await h.runRetained('builtin-run') : await start();
    if (environmentRefused) {
      expect(result).toMatchObject({ state: 'failed', reason: 'deployment_access_denied' });
      expect(transitions).toEqual([]);
      expect(h.sessionTargets).toEqual([]);
      return;
    }
    expect(h.sessionInputs.map(({ stepId }) => stepId), JSON.stringify({ result, transitions,
      invocations: h.store.list().map(({ blockId, lifecycle, reason }) => ({ blockId, lifecycle, reason })),
    })).toContain('fix');
    expect(transcriptReads).toEqual([workSessionId]);
    const reviewerRequest = h.launches.find(({ request }) => request.intent === 'review')?.request;
    expect(reviewerRequest?.instructions).toEqual(expect.stringContaining(workMarker));
    expect(reviewerRequest?.instructions).not.toContain(otherMarker);
    expect(watches).toEqual(ready ? [expect.objectContaining({ lifetimeSession: { sessionId: workSessionId } })] : []);
    expect(transitions.map(({ claim }) => claim)).toEqual([{ kind: 'take' }, ready ? {
      kind: 'result', finish: { kind: 'leave_in_review', prRef: { url: 'https://example.test/pr/1' },
        ...(linked ? { sentryIssueRef: { source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, kindId: 'error-issue',
            collisionScope: 'fixture', entryId: 'sentry-issue' },
          deployTo: { environmentId: environment.id, projectSourceId: environment.projectSourceId } } : {}) },
    } : { kind: 'release' }]);
    const evidence = JSON.stringify({ result, steps: h.store.list().filter(row => row.lifecycle !== 'completed')
      .map(({ blockId, lifecycle, reason }) => ({ blockId, lifecycle, reason })) });
    const resolveTarget = { id: TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1, input: { v: 1, kind: 'conversationAmongLinks', links: taskLinks } };
    const readDetail = { id: TRIAGE_READ_ENTRY_DETAIL_ACTION_ID_V1, input: { v: 1, entryRef: { source, ...localRef },
      sourceInstanceId: sourceInstance.sourceInstanceId } };
    if (posting === 'applied' || posting === 'failed' || posting === 'uncertain') {
      expect(postingActions, evidence).toEqual([resolveTarget, readDetail,
        { id: GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1, input: { v: 1, instance, localRef,
          routingToken: locator.routingToken, body: 'Fix the incident\n\nPull request: https://example.test/pr/1' } },
      ]);
      if (posting !== 'applied') {
        expect(h.store.list().filter(row => row.blockId === 'post-task-result')).toEqual([
          expect.objectContaining({ lifecycle: posting === 'failed' ? 'failed' : 'outcome_uncertain', reason: failure.code }),
        ]);
        await h.runRetained('builtin-run');
        expect(postingActions).toHaveLength(3);
        expect(transitions).toHaveLength(2);
        return;
      }
    } else {
      expect(postingActions).toEqual(posting === 'unavailable' || posting === 'other-provider' ? [resolveTarget] : []);
    }
    if (posting === 'unavailable') {
      expect(h.store.list().find(row => row.blockId === 'resolve-task-result-target')).toMatchObject({
        lifecycle: 'completed', result: { kind: 'unavailable', remedy: 'Connect a source' },
      });
    }
    if (posting === 'refused-settlement') {
      expect(h.store.list().find(row => row.blockId === 'finish-task')).toMatchObject({
        result: { status: 'refused', reason: 'task_claim_conflict' },
      });
    }
    expect(result, evidence).toMatchObject(ready
      ? { state: 'succeeded', finalOutput: 'https://example.test/pr/1' }
      : { state: 'skipped', skippedReason: 'no_work' });
  });

  it('admits a Session-bound Review Workflow on its resolved workspace without starting a reviewer', async () => {
    const h = harness({ prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
      // Substitute filesystem and SCM inspection only; retain workspace admission.
      pathIsDirectory: async () => true,
      inspectLocation: async () => ({ inspection: { rootPath: workspace.directory } }),
    }) });
    const result = await h.executeAction('review.start', {
      sessionId: 'origin', cwd: workspace.directory, scope: 'repository', instructions: 'Review this repository read-only.',
      reviewers: [{ kind: 'session', session: { serverId: 'home', sessionId: 'origin' } }],
    }, { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'read-only',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' },
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
      admission: 'created', run: { machineId: workspace.machineId, state: 'running' },
      reviewRound: { reviewId: expect.any(String), roundOrdinal: 1 },
    } });
    expect(h.launches).toEqual([]);
  });

  it('retains the declared Review storage failure without replaying an uncertain Hunt write', async () => {
    const failure: ActionExecuteFailure = { ok: false, errorCode: 'action_failed', error: 'action_failed',
      details: { reasonCode: 'review_record_write_unavailable' }, failureCause: {
        phase: 'artifact.create', errorClass: 'HttpStatusError', errorCode: 'database_unavailable', httpStatus: 503,
      } };
    const h = harness({ reviewCreateFailure: failure });
    const snapshot = await accepted(builtin('repository-review'), { cwd: '/repo', instructions: 'Find repository issues.',
      reviewers: [{ kind: 'engine', engineId: engine }],
    }, false);
    expect(await h.runAccepted(snapshot, false, 'uncertain-hunt')).toMatchObject({ state: 'outcome_uncertain' });
    const retained = h.store.list().find(row => row.blockId === 'review');
    expect(retained).toMatchObject({ lifecycle: 'outcome_uncertain', result: failure.details, failureCause: failure.failureCause });
    expect(h.launches).toEqual([]);
    expect(await h.runAccepted(snapshot, false, 'uncertain-hunt')).toMatchObject({ state: 'outcome_uncertain' });
    expect(h.store.list().find(row => row.blockId === 'review')).toEqual(retained);
  });
  it.each([false, true])('retains saved Hunt lineage through real Review execution (composed: %s)', async composed => {
    const reviewIds: string[] = [];
    for (const runId of ['hunt-first-attempt', 'hunt-retry']) {
      const h = harness({ reviewCounts: { total: 0, needsDecision: 0 },
        reviewerUsage: { inputTokens: 100, outputTokens: 20, costUsd: 0.5 } });
      const snapshot = await accepted(builtin('repository-review'), { cwd: '/repo', instructions: 'Find repository issues.',
        reviewers: [{ kind: 'engine', engineId: engine }, ...(composed ? [{ kind: 'engine', engineId: otherEngine }] : [])],
      }, false, false, { source: { kind: 'saved', definitionId: 'saved-hunt',
        revision: { headerVersion: 2, bodyVersion: 2 }, savedBy: null } });
      const outcome = await h.runAccepted(snapshot, false, runId);
      expect(outcome).toMatchObject({ state: 'succeeded' });
      const reviews = h.launches.filter(launch => launch.request.intent === 'review');
      expect(reviews).toHaveLength(composed ? 2 : 1);
      expect(h.readRunUsage(runId)).toEqual(composed ? { inputTokens: 200, outputTokens: 40, costUsd: 1 }
        : { inputTokens: 100, outputTokens: 20, costUsd: 0.5 });
      for (const launch of reviews) {
        const intentInput = launch.request.intentInput as Readonly<Record<string, unknown>>;
        const round = ReviewRoundBindingV1Schema.parse(intentInput.reviewRound);
        expect(h.readReviewMetadata(round.reviewId)).toMatchObject({ workflowId: 'saved-hunt', sourceKind: 'workflow' });
        if (!reviewIds.includes(round.reviewId)) reviewIds.push(round.reviewId);
      }
    }
    expect(reviewIds).toHaveLength(2);
  });
  it.each(['bug', 'question', 'request'] as const)('preserves the original issue in the %s response after classification', async kind => {
    const issue = 'Write exactly FIXED_224 to the scoped issue file; preserve this instruction verbatim.';
    const h = harness({ agentResult: { kind, summary: 'A deliberately lossy summary' } });
    const definition = getWorkflowStarterExamplesV1().find(example => example.key === 'triage-an-issue')!.definition;
    await h.run(definition, { issue }, false);
    const response = h.store.list().find(row => row.blockId === (kind === 'bug' ? 'fix' : 'reply'));
    expect(response?.input?.input).toContain(issue);
    expect(response?.input?.input).toContainEqual({ kind, summary: 'A deliberately lossy summary' });
  });
  it('leaves a pending question with its person when starting the triage Workflow by hand', async () => {
    const submit = vi.fn<NonNullable<ActionExecutorDeps['sessionUserActionAnswer']>>().mockResolvedValue({ ok: true });
    const h = harness({
      triggeringPendingRequest: { requestId: 'native-question', kind: 'user_action', tool: 'question',
        arguments: { questions: [{ id: 'choice', question: 'Continue?', options: [{ id: 'yes', label: 'Yes' }] }] } },
      sessionUserActionAnswer: submit,
    });
    const { definition } = getWorkflowStarterExamplesV1().find(example => example.key === 'triage-session-questions')!;
    const outcome = await h.run(definition, { sourceSessionId: 'origin' });
    expect(outcome).toMatchObject({ state: 'skipped', skippedReason: 'no_work', skippedSummary: 'no_triggering_question' });
    expect(submit).not.toHaveBeenCalled();
  });
  const participants = ['one', 'two'].map(sessionId => ({ kind: 'session' as const, session: { serverId: 'home', sessionId } }));
  it.each([
    { edit: 'reordering', otherSessionIds: ['three', 'one'] },
    { edit: 'removing', otherSessionIds: ['one'] },
  ])('reviews the exact second answer after $edit other captured participants', async ({ otherSessionIds }) => {
    const discussion = { serverId: 'home', discussionId: 'discussion' };
    const message = (id: string, seq: number, sessionId?: string, parent?: string) => DiscussionOpenedMessageV1Schema.parse({
      id, seq, discussionId: discussion.discussionId, localId: null, authorAccountId: null, accountActor: null,
      producerV1: sessionId ? { v: 1, kind: 'agent', sessionId } : null,
      content: { v: 1, parts: [{ t: 'text', text: 'Compare' }] }, mentionedAccountIds: [], createdAt: seq,
      messageRef: { kind: 'discussion', discussion, messageId: id },
      ...(parent ? { replyTarget: { kind: 'message', messageId: parent } } : {}),
    });
    const messages = [message('question', 1), message('one', 2, 'one', 'question'), message('two', 3, 'two', 'question'),
      message('three', 4, 'three', 'question'), message('four', 5, 'four', 'question'), message('five', 6, 'five', 'question'),
      message('review', 7, 'reviewer', 'two'), message('peer-review', 8, 'peer-reviewer', 'two'),
      message('contrast', 9, 'contraster', 'two')];
    const draft = captureWorkflowDiscussionV1({ discussion, messageIds: messages.map(message => message.id), choices: [
      { messageId: 'four', role: 'step', instruction: 'Consider the risks independently.' },
      { messageId: 'five', role: 'step', instruction: 'Consider the risks independently.' },
      { messageId: 'contrast', role: 'step', instruction: 'Compare the exact supplied answer with the question.' },
    ] }, messages);
    expect(draft.status).toBe('ready');
    if (!draft.definition) throw new Error('missing_capture_definition');
    const h = harness({ session: id => id === 'step_2' ? 'EXACT-SECOND-ANSWER' : 'OTHER-ANSWER' });
    expect(await h.run(draft.definition, { ...draft.inputs,
      participants: otherSessionIds.map(sessionId => ({ kind: 'session', session: { serverId: 'home', sessionId } })),
    })).toMatchObject({ state: 'succeeded' });
    const reviews = h.sessionInputs.filter(input => ['reviewer', 'peer-reviewer', 'contraster'].includes(input.sessionId));
    expect(reviews.map(input => input.sessionId).sort()).toEqual(['contraster', 'peer-reviewer', 'reviewer']);
    for (const reviewed of reviews) {
      expect(reviewed.text).toContain('EXACT-SECOND-ANSWER');
      expect(reviewed.text).not.toContain('OTHER-ANSWER');
    }
    expect(h.sessionInputs.filter(input => input.stepId === 'step_1').map(input => input.sessionId).sort())
      .toEqual([...otherSessionIds].sort());
    expect(h.sessionInputs.filter(input => input.stepId === 'step_2').map(input => input.sessionId)).toEqual(['two']);
    expect(h.sessionInputs.filter(input => input.stepId === 'step_4')).toHaveLength(2);
  });
  it.each(['Code', 'Fixed Claude'] as const)('starts %s with the resolved model and source', async presetName => {
    const { DEFAULT_SESSION_PRESET_ID, readBuiltInSessionPreset } = await import('@happier-dev/protocol/profiles/visibilityV1');
    const code = readBuiltInSessionPreset(DEFAULT_SESSION_PRESET_ID)!;
    const modelSelection = { v: 2 as const, updatedAt: 1,
      ref: { source: 'account_provider_connection' as const, agentTargetKey: otherEngine, providerConnectionId: 'private-zai', modelId: 'GLM-4.7' } };
    const fixedModel = { ...modelSelection, ref: { ...modelSelection.ref, providerConnectionId: 'fixed-source', modelId: 'fixed-model' } };
    const preset = presetName === 'Code' ? code : { ...code, id: 'fixed-claude', name: presetName, isBuiltIn: false,
      preferredAgentTargetKey: otherEngine, preferredModelSelection: fixedModel };
    const configuration = { mode: { value: 'plan', updatedAtMs: 1 }, options: { verbosity: { value: 'low', updatedAtMs: 1 } } };
    const participant = { kind: 'agent', choice: { kind: 'preset', presetId: preset.id, presetName },
      placement: { executionTarget: { serverId: 'home', machineId: workspace.machineId },
        directory: { kind: 'path', path: workspace.directory } },
      presetEngineFallback: { agentTargetKey: otherEngine, modelSelection, configuration } };
    const snapshot = await accepted(builtin('fresh-opinions'),
      { question: 'Compare', participants: [participant, participants[0]!], synthesis: false }, true, false,
      { effects: { readLaunchProfile: async id => id === preset.id ? preset : null } });
    const onFreshSessionStart = vi.fn();
    const h = harness({ freshSessionId: 'code-reviewer', onFreshSessionStart });
    const outcome = await h.runAccepted(snapshot);
    expect(onFreshSessionStart, JSON.stringify({ outcome, failures: h.store.list()
      .filter(row => row.lifecycle === 'failed').map(row => ({ blockId: row.blockId, reason: row.reason, message: row.reasonMessage })) }))
      .toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        agentTarget: otherAgentTarget, profileId: preset.id, modelSelection: presetName === 'Code' ? modelSelection : fixedModel,
        configuration: expect.objectContaining({ mode: configuration.mode, options: configuration.options }),
      }));
  });
  it.each([false, true])('previews the real Agent comment approval route with saved Allow = %s', async savedAllow => {
    const ref = GITHUB_COMMENT_CREATE_ACTION_REF_V1;
    const actionId = formatQualifiedPluginActionId(ref);
    const serverId = 'home';
    const accountId = 'comment-owner';
    const defaultSettings = normalizeActionsSettingsV1(undefined);
    const settings = savedAllow
        ? setActionApprovalOverride({ settings: defaultSettings, actionId, surface: 'agent', approvalRequired: false })
        : defaultSettings;
    const declaration = PluginManifestV2Schema.parse(GITHUB_MANIFEST).contributes.actions.find(action => action.id === ref.localId);
    if (!declaration) throw new Error('The bundled GitHub comment Action is missing');

    let sent = 0;
    let asked = 0;
    const runtime = createExternalActionRuntime('global', ref.pluginId, undefined, undefined, undefined, undefined,
        undefined, 'writesRemote', undefined, { executionTarget: 'account', localId: ref.localId, surfaces: ['agent'],
            confirmationWhen: declaration.confirmationWhen, confirmation: declaration.confirmation, inputSchema: declaration.inputSchema,
            readAccountScope: async () => ({ serverId, accountId }),
            // Substitute only the remote write side of the Account Action.
            runAccount: async () => { sent++; return { sent: true }; } });
    onTestFinished(() => runtime.dispose());
    const contribution = readResolvedActionContribution(runtime.contributes, ref);
    if (!contribution) throw new Error('Expected the projected GitHub comment contribution');
    const outgoingAllowed = readSpawnOutgoingAllowed(contribution, settings);
    expect(outgoingAllowed).toBe(savedAllow);

    const source = { pluginId: ref.pluginId, localId: 'github-forge' };
    const instance = {
      v: 1, instance: { source, sourceInstanceId: '00000000-0000-4000-8000-000000000033' },
      localInstanceKey: 'octo/repo', configuration: { v: 1, token: 'repo-42' },
      binding: { purpose: 'github-source', source: 'native', service: { pluginId: ref.pluginId, localId: 'github' } },
    };
    const postComment = vi.fn(async (sessionId: string) => {
      const bridge = createActionToolExecutorBridge({
          surface: 'agent', prepareContributedToolInputAtExecution: true, getActionsSettings: () => settings,
          executor: { execute: async (_id, input, context) => {
              const approvalContext: ActionExecutorContext = {
                  ...context, runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
                  defaultSessionId: sessionId,
                  actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
              };
              const attempt = await executeContributedAction({
                  runtimeRegistry: runtime, actionId: buildQualifiedPluginContributionKey(ref), input, actionsSettings: settings, approvalContext,
                  context: { surface: 'agent', invocationSurface: 'agent', defaultSessionId: sessionId, approvalInputCustody: 'live_only' },
                  requestCurrentIntent: async () => { asked++; return { status: 'unavailable', code: 'fixture_no_yes' }; },
              });
              if (!attempt.matched) throw new Error('Expected the Session to reach the comment Action');
              return attempt.result;
          } },
      });
      return await dispatchBuiltInHappierTool({
          toolName: 'action_execute', sessionId, surface: 'agent', pluginToolCatalog: [], getActionsSettings: () => settings,
          args: { actionId, input: { v: 1, instance, localRef: { kindId: 'issue', collisionScope: 'github:42', entryId: '42' },
              routingToken: 'octo/repo', body: 'Review complete.' } },
          deps: { changeTitle: async () => { throw new Error('Unexpected Session title change'); },
              executeActionByToolName: bridge.executeActionByToolName },
      });
    });
    const onFreshSessionStart = vi.fn();
    const h = harness({
      accountId, serverId, freshSessionId: 'workflow-started-session', onFreshSessionStart,
      sessionInputResult: async sessionId => {
        await postComment(sessionId);
        return { kind: 'final_text', text: 'Finished reviewing the issue' };
      },
    });
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, defaults: {}, inputs: [{ name: 'responder', valueType: 'json', inputType: { hostType: 'agentParticipant' }, required: true }],
      blocks: [{ kind: 'step', id: 'review', result: { kind: 'text' },
        document: { text: 'Review the issue and post your comment', references: [], attachments: [] },
        execution: { participant: { kind: 'input', name: 'responder' } } }],
    });
    const snapshot = await accepted(definition, { responder: { kind: 'model', launch: {
      executionTarget: { serverId, machineId: workspace.machineId },
      directory: { kind: 'path', path: workspace.directory },
      agentTarget, permissionMode: 'default',
    } } }, false);
    const outcome = await h.runAccepted(snapshot, false);
    expect(onFreshSessionStart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentTarget, permissionMode: 'default' }));
    expect(postComment, JSON.stringify({ outcome, invocations: h.store.list() })).toHaveBeenCalledExactlyOnceWith('workflow-started-session');
    const result = await postComment.mock.results[0]!.value;
    expect(result.ok, JSON.stringify(result)).toBe(outgoingAllowed);
    expect(asked, JSON.stringify(result)).toBe(savedAllow ? 0 : 1);
    expect(sent).toBe(savedAllow ? 1 : 0);
  });

  it('runs Fresh opinions independently and skips synthesis when every participant passes', async () => {
    const h = harness({ reply: () => ({ kind: 'pass' }) });
    expect(await h.run(builtin('fresh-opinions'), { question: 'Compare', participants, synthesis: true })).toMatchObject({ state: 'succeeded' });
    expect(h.sessionInputs.map(input => input.stepId)).toEqual(['answer', 'answer']);
    expect(h.sessionInputs.every(input => !input.text.includes('session finished'))).toBe(true);
  });
  it.each([2, 23])('executes exactly the selected %s Fresh-opinion reviewers without a cutoff or hidden participant effects', async count => {
    const selected = Array.from({ length: count }, (_, index) => ({ kind: 'session' as const,
      session: { serverId: 'home', sessionId: `selected-reviewer-${index}` } }));
    const question = `Review the source at /work/${'nested-review-source/'.repeat(96)}answer.ts`;
    const h = harness({ session: () => 'Independent selected answer',
      reply: sessionId => ({ kind: 'answer', result: { sessionId, messageId: 'selected-answer' } }) });
    expect(await h.run(builtin('fresh-opinions'), { question, participants: selected, synthesis: false }))
      .toMatchObject({ state: 'succeeded' });
    expect(h.sessionInputs).toHaveLength(count);
    expect(h.sessionInputs.map(input => input.sessionId).sort()).toEqual(selected.map(row => row.session.sessionId).sort());
    expect(h.sessionInputs.every(input => input.stepId === 'answer' && input.text.includes(question))).toBe(true);
    expect(h.launches).toHaveLength(0);
  });
  it('synthesizes successful and failed Fresh opinions without retrying the failed participant', async () => {
    const h = harness({ session: id => id === 'answer' ? 'FAST-ANSWER' : 'SYNTHESIS',
      reply: (sessionId, stepId) => sessionId === 'two' && stepId === 'answer' ? { kind: 'failed' }
        : { kind: 'answer', result: { sessionId, messageId: 'answer' } } });
    expect(await h.run(builtin('fresh-opinions'), { question: 'Compare', participants, synthesis: true }))
      .toMatchObject({ state: 'succeeded', completedWithFailures: true, finalOutput: { allPassed: false,
        outcomeReferences: expect.arrayContaining([expect.objectContaining({ kind: 'failed' }), expect.objectContaining({ kind: 'answer', result: 'FAST-ANSWER' })]) } });
    expect(h.sessionInputs.filter(input => input.stepId === 'answer')).toHaveLength(2);
    expect(h.sessionInputs.filter(input => input.stepId === 'answer').every(input => !input.text.includes('FAST-ANSWER'))).toBe(true);
    const synthesis = h.sessionInputs.find(input => input.stepId === 'synthesis')?.text;
    expect(synthesis?.split('\n').find(line => line.includes('FAST-ANSWER')))
      .toContain('"author":{"kind":"agent_session","sessionId":"one"}');
    expect(synthesis).toContain('failed');
  });
  it('reviews the exact first answer through a typed reviewer and does not review a pass', async () => {
    const h = harness({ session: id => id === 'answer' ? 'EXACT-FIRST-ANSWER' : 'reviewed' });
    expect(await h.run(builtin('answer-and-review'), { question: 'Compare', answerer: participants[0]!, reviewer: participants[1]! }))
      .toMatchObject({ state: 'succeeded' });
    expect(h.sessionInputs.find(input => input.stepId === 'review')?.text).toContain('EXACT-FIRST-ANSWER');
    expect(h.sessionInputs.find(input => input.stepId === 'review')?.text).toContain('<happier_discussion_context>');
    const pass = harness({ reply: () => ({ kind: 'pass' }) });
    await pass.run(builtin('answer-and-review'), { question: 'Compare', answerer: participants[0]!, reviewer: participants[1]! });
    expect(pass.sessionInputs.map(input => input.stepId)).toEqual(['answer']);
  });
  it('ends Debate on typed all-pass before another round or digest call', async () => {
    const h = harness({ reply: () => ({ kind: 'pass' }) });
    expect(await h.run(builtin('debate'), { question: 'Compare', participants, rounds: 4 })).toMatchObject({ state: 'succeeded' });
    expect(h.sessionInputs).toHaveLength(2);
    expect(h.sessionInputs.every(input => input.stepId === 'reply')).toBe(true);
  });
  it('ends a Debate with no eligible speakers without treating a failure as pass or retrying it', async () => {
    const h = harness({ reply: sessionId => sessionId === 'two' ? { kind: 'failed' } : { kind: 'pass' } });
    expect(await h.run(builtin('debate'), { question: 'Compare', participants, rounds: 3 }))
      .toMatchObject({ state: 'succeeded', completedWithFailures: true });
    expect(h.sessionInputs).toHaveLength(2);
    expect(h.store.list().find(row => row.blockId === 'outcomes')?.result).toMatchObject({ allPassed: false, hasNext: false });
  });
  it('uses the explicitly selected Debate digest author through the ordinary participant owner', async () => {
    const h = harness({ reply: sessionId => ({ kind: 'answer', result: { sessionId, messageId: 'answer' } }) });
    const digestAuthor = { kind: 'session', session: { serverId: 'home', sessionId: 'scribe' } };
    expect(await h.run(builtin('debate'), { question: 'Compare', participants, rounds: 1, digestAuthor })).toMatchObject({ state: 'succeeded' });
    expect(h.sessionInputs.find(input => input.stepId.includes('digest'))?.sessionId).toBe('scribe');
  });
  it('gives Debate round two the previous digest and removes an unaddressed passer', async () => {
    const h = harness({ reply: sessionId => sessionId === 'two' ? { kind: 'pass' }
      : { kind: 'answer', result: { sessionId, messageId: 'answer' } },
      session: id => id.endsWith('digest') ? 'PREVIOUS-ROUND-DIGEST' : 'answer' });
    expect(await h.run(builtin('debate'), { question: 'Compare', participants, rounds: 2 })).toMatchObject({ state: 'succeeded' });
    const later = h.sessionInputs.filter(input => input.stepId === 'reply').slice(2);
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ sessionId: 'one' });
    expect(later[0]?.text).toContain('PREVIOUS-ROUND-DIGEST');
  });
  it('runs Panel planners as typed participants and refuses contradictory engine choices', async () => {
    const h = harness();
    expect(await h.run(builtin('plan-with-a-panel'), { request: 'Plan it', participants })).toMatchObject({ state: 'waiting_for_review' });
    expect(h.sessionInputs.filter(input => input.stepId === 'participant-plan')).toHaveLength(2);
    expect(h.launches.find(launch => String(launch.request.instructions).includes('Produce the requested plan'))?.request.instructions)
      .toContain('"sessionId":"one"');
    expect(h.events).not.toContain('plan');
    await expect(h.run(builtin('plan-with-a-panel'), { request: 'Plan it', participants, engines: [otherEngine] })).rejects.toThrow('invalid_input');
  });
  it.each([false, true])('captures human context once per Debate round; only explicit addressing restores a passer (watcher: %s)', async watcher => {
    let reads = 0;
    const h = harness({ reply: sessionId => sessionId === 'two' ? { kind: 'pass' }
      : { kind: 'answer', result: { sessionId, messageId: 'answer' } }, session: id => id.endsWith('digest') ? 'DIGEST' : 'PEER-ANSWER',
      discussionRead: async args => {
        if (args.actionId !== 'discussion.read') throw new Error('unexpected_discussion_action');
        const { discussionId: _discussionId, ...query } = args.input;
        const selection = DiscussionMessagesQueryV1Schema.safeParse(query);
        if (!selection.success) return { ok: false, errorCode: 'discussion_invalid_content', error: 'discussion_invalid_content' };
        const initial = reads++ === 0;
        const seq = (selection.data.afterSeq ?? 2) + 1;
        return DiscussionReadResultV1Schema.parse({ v: 1, serverId: 'home', discussionId: 'discussion', messageSeq: initial ? 2 : 4,
          hasMoreOlder: !initial, incomplete: false, messages: initial ? [] : [{
            id: `human-${seq}`, discussionId: 'discussion', localId: null, seq, authorAccountId: null, accountActor: null, producerV1: null,
            createdAt: seq, mentionedAccountIds: [], content: { v: 1, parts: [{ t: 'text', text: seq === 4 ? 'NEW-HUMAN-CONTEXT' : 'READDRESS-TWO' }] },
            addressingV1: { throughSeq: seq, participantSessionIds: seq === 3 ? ['two'] : [], ...(watcher && seq === 3 ? { watcherSessionIds: ['two'] } : {}) },
            messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: `human-${seq}` },
          }] });
      } });
    expect(await h.run(builtin('debate'), { question: 'Compare', participants, rounds: 2 })).toMatchObject({ state: 'succeeded' });
    const turns = h.sessionInputs.filter(input => input.stepId === 'reply');
    expect(turns).toHaveLength(watcher ? 3 : 4);
    expect(turns.slice(0, 2).every(input => !input.text.includes('NEW-HUMAN-CONTEXT') && !input.text.includes('PEER-ANSWER'))).toBe(true);
    expect(turns.slice(2).every(input => input.text.includes('NEW-HUMAN-CONTEXT') && input.text.includes('READDRESS-TWO'))).toBe(true);
    expect(reads).toBe(3);
  });
  it('retains a Discussion scope refusal in the failed Debate round row', async () => {
    const h = harness({ serverId: 'foreign-home', discussionRead: async () => { throw new Error('unexpected_discussion_read'); } });
    const snapshot = await accepted(builtin('debate'), { question: 'Compare', participants, rounds: 2 }, false, true);
    expect(await h.runAccepted(snapshot, false)).toMatchObject({ state: 'failed' });
    expect(h.store.list().find(row => row.blockId === 'context')).toMatchObject({ lifecycle: 'failed',
      reason: 'invalid_reference_scope', reasonMessage: 'invalid_reference_scope' });
    expect(h.sessionInputs).toHaveLength(0);
  });
  it('retains the typed refusal for a foreign-Home Debate context page before any participant turn', async () => {
    const h = harness({ discussionRead: async () => DiscussionReadResultV1Schema.parse({
      v: 1, serverId: 'foreign-home', discussionId: 'discussion', messageSeq: 2, hasMoreOlder: false, incomplete: false, messages: [],
    }) });
    await expect(h.run(builtin('debate'), { question: 'Compare', participants, rounds: 2 }))
      .resolves.toEqual({ state: 'interrupted', reason: 'workflow_discussion_context_unavailable' });
    expect(h.store.list().find(row => row.blockId === 'context')).toMatchObject({ lifecycle: 'failed',
      reason: 'workflow_discussion_context_unavailable' });
    expect(h.sessionInputs).toHaveLength(0);
  });
  it('dispatches input-bound scalar engines and replays the accepted selections after authored defaults change', async () => {
    const alternateTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const choices = {
      answerer: { agentTarget, modelSelection: { v: 1 as const, updatedAt: 0,
        ref: { agentTargetKey: engine, providerConnectionId: null, modelId: 'answer-model' } } },
      reviewer: { agentTarget: alternateTarget, modelSelection: { v: 1 as const, updatedAt: 0,
        ref: { agentTargetKey: otherEngine, providerConnectionId: null, modelId: 'review-model' } } },
    };
    const definition: WorkflowDefinitionV1 = { version: 1,
      inputs: [{ name: 'choices', valueType: 'json', required: true }],
      defaults: { agentTarget: alternateTarget }, blocks: ['answerer', 'reviewer'].map((name): WorkflowStep => ({
        kind: 'step', id: name, document: { text: `Ask ${name}`, references: [], attachments: [] }, input: [], result: { kind: 'text' },
        execution: { engine: { kind: 'input', name: 'choices', path: [name] }, executionTarget: { kind: 'detached_run' },
          conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
      })) };
    const snapshot = await accepted(definition, { choices });
    // Mutable authoring data is not restart authority. Each coordinator instance
    // consumes the admitted snapshot while the native transport keeps its runs.
    choices.answerer.modelSelection.ref.modelId = 'changed-after-admission';
    definition.defaults.agentTarget = agentTarget;
    const h = harness({ agentResult: 'An independent answer' });
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'succeeded' });
    expect(h.launches.map(({ request, sessionId }) => ({ sessionId, target: request.backendTarget,
      model: request.modelId }))).toEqual([
      { sessionId: null, target: agentTarget, model: 'answer-model' },
      { sessionId: null, target: alternateTarget, model: 'review-model' },
    ]);
    const executionIds = h.store.list().filter(row => row.execution).map(row => row.recordId);
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'succeeded' });
    expect(h.store.list().filter(row => row.execution).map(row => row.recordId)).toEqual(executionIds);
    expect(h.launches).toHaveLength(2);
  });
  it('dispatches every item-bound engine to its own native target through the accepted loop binding', async () => {
    const alternateTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const definition: WorkflowDefinitionV1 = { version: 1,
      inputs: [{ name: 'engines', valueType: 'json', required: true }], defaults: { agentTarget },
      blocks: [{ kind: 'loop', id: 'opinions', repetition: { kind: 'items', items: { kind: 'input', name: 'engines' },
        execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [{
        kind: 'step', id: 'opinion', document: { text: 'Give an independent opinion', references: [], attachments: [] },
        input: [], result: { kind: 'text' }, execution: { engine: { kind: 'item', field: 'value' },
          executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
      }] }] };
    const h = harness({ agentResult: 'An independent opinion' });
    expect(await h.run(definition, { engines: [{ agentTarget }, { agentTarget: alternateTarget }] }))
      .toMatchObject({ state: 'succeeded' });
    expect(h.launches.map(({ request, sessionId }) => ({ sessionId, target: request.backendTarget })))
      .toEqual(expect.arrayContaining([{ sessionId: null, target: agentTarget }, { sessionId: null, target: alternateTarget }]));
    expect(h.launches).toHaveLength(2);
    expect(h.store.list().filter(row => row.blockId === 'opinion').map(row => row.lifecycle)).toEqual(['completed', 'completed']);
  });
  async function firingGoalFixture(beforeRemove?: () => Promise<void>) {
    const rows = new Map<string, AutomationDefinitionDetail>();
    const removals: string[] = [];
    const claims = new Map<string, { sessionId: string; triggerId: string; automationId: string }>();
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected persistence operation'); };
    const deps: WorkflowTriggerActionsDependencies = {
      newId: (kind) => kind === 'automation' ? 'firing-automation' : 'firing-trigger',
      resolveWorkflow: async () => ({ definition: builtin('keep-going') }),
      resolveSession: async () => ({ project: { machineId: workspace.machineId, directory: workspace.directory }, nativeGoalOwner: false }),
      resolveRunTrigger: async (runId) => claims.get(runId) ?? null,
      openContext: async (row) => row.executionRecipe?.v === 2 && row.executionRecipe.workflow.t === 'plain'
        ? row.executionRecipe.workflow.v : null,
      sealContext: async ({ templateVersion, context }) => ({ v: 2, templateVersion,
        workflow: { t: 'plain', v: context }, triggerEvidence: null }),
      openSessionLifecycleTrigger: async (row, item) => {
        const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, automationId: row.id, triggerId: item.id, triggerRevision: item.revision, triggerKind: item.kind },
          envelope: JSON.parse(item.triggerDefinitionEnvelope) });
        if (opened.kind !== 'available') throw new Error(opened.kind);
        return AutomationSessionLifecycleTriggerSchema.parse(opened.definition);
      },
      automations: {
        list: async () => ({ automations: [...rows.values()], nextCursor: null }),
        listDetails: async () => ({ automations: [...rows.values()], nextCursor: null }),
        get: async (id) => rows.get(id) ?? null,
        create: async (input) => {
          const row: AutomationDefinitionDetail = { id: input.automationId, name: input.name, description: null,
            enabled: input.enabled, targetType: null, existingSessionId: null, templateVersion: 1,
            lastRunAt: null, createdAt: 1, updatedAt: 1, workflowDefinitionId: input.workflowDefinitionId,
            scopeSessionId: input.scopeSessionId, executionRecipe: input.executionRecipe,
            assignments: [{ machineId: workspace.machineId, enabled: true, priority: 0, updatedAt: 1 }],
            triggers: input.triggers.map(({ triggerId, trigger }) => {
              const { enabled, ...definition } = trigger;
              const lifecycle = AutomationSessionLifecycleTriggerSchema.parse(definition);
              return AutomationTriggerDetailSchema.parse({ ...projectAutomationSessionLifecycleStructuralTrigger(lifecycle),
                enabled, id: triggerId, revision: 0, createdAt: 1, updatedAt: 1, remainingOccurrences: 1,
                status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: JSON.stringify(
                  sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding: { v: 1,
                    automationId: input.automationId, triggerId: AutomationTriggerIdSchema.parse(triggerId),
                    triggerRevision: 0, triggerKind: 'sessionLifecycle' }, definition: lifecycle })) });
            }),
          };
          rows.set(row.id, row); return row;
        },
        reconcile: async (id, input, _current, beforeWrite) => {
          await beforeWrite?.();
          await beforeRemove?.();
          const row = rows.get(id);
          if (!row) throw new Error('Missing Automation');
          removals.push(...input.removedTriggers.map((item) => item.triggerId));
          const next = { ...row, triggers: row.triggers.filter((trigger) =>
            !input.removedTriggers.some((item) => item.triggerId === trigger.id)) };
          rows.set(id, next); return next;
        },
        delete: unexpected,
      },
    };
    const triggers = createWorkflowTriggerActions(deps);
    const added = await triggers.sessionAdd({ sessionId: 'origin', target: { kind: 'workflow', ref: 'builtin:keep-going' },
      trigger: { kind: 'sessionLifecycle', enabled: true, subject: { kind: 'session', serverId: 'home', sessionId: 'origin' }, events: ['parentTurnCompleted'],
        policy: { kind: 'everyMatch' } } });
    if (!added.triggerId) throw new Error('Missing firing trigger');
    const firing = { sessionId: 'origin', triggerId: added.triggerId, automationId: added.set.automationId };
    claims.set('first-occurrence', firing);
    claims.set('coalesced-occurrence', firing);
    const definitions = createWorkflowDefinitionActions({ artifactStore: { list: async () => ({ items: [] }), read: async () => null,
      create: unexpected, update: unexpected, delete: unexpected }, encodeListCursor: (row) => row.artifactId,
      assertDefinitionWriteAllowed: async () => undefined });
    const workflowAction = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions, triggers,
      runs: { execute: unexpected } });
    return { rows, removals, firing, workflowAction, triggers };
  }
  it('FIX80 settles both done occurrences while removing only their claim-bound firing trigger once', async () => {
    // Only Home persistence/authorized Run reads are substituted. The trigger
    // owner, family registration, executor, Goal router and coordinator are real.
    const { rows, removals, firing, workflowAction } = await firingGoalFixture();
    const h = harness({ happierGoal: true, checks: [{ verdict: 'done' }, { verdict: 'done' }, { verdict: 'done' }], workflowAction });
    const evidence = { automationId: firing.automationId, triggerId: firing.triggerId };
    expect(await h.run(builtin('keep-going'), evidence, true, 'first-occurrence')).toMatchObject({ state: 'succeeded' });
    const completedGoal = { nativeGoalOwner: false, workState: { primaryItemId: 'goal:derived:happier:session-goal',
      items: [{ id: 'goal:derived:happier:session-goal', origin: 'happier', title: 'Finish the objective', status: 'complete' }] } };
    expect(await h.readGoal()).toMatchObject(completedGoal);
    expect(await h.run(builtin('keep-going'), evidence, true, 'coalesced-occurrence')).toMatchObject({ state: 'succeeded' });
    // Goal writes may refresh updatedAt; completion succeeds on the same Goal
    // without reopening it or replacing its objective.
    expect(await h.readGoal()).toMatchObject(completedGoal);
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }, { sessionId: 'origin', status: 'complete' }]);
    expect(removals).toEqual([firing.triggerId]);
    expect(rows.get(firing.automationId)?.triggers).toEqual([]);
    // An unrelated trigger is still refused after the legitimate trigger is gone.
    // The failed detach stays visible while the Run follows its continue policy.
    expect(await h.run(builtin('keep-going'), { automationId: firing.automationId, triggerId: 'unrelated-trigger' }, true, 'coalesced-occurrence'))
      .toMatchObject({ state: 'succeeded' });
    expect(h.store.list().find(row => row.blockId === 'detach'))
      .toMatchObject({ lifecycle: 'failed', reason: 'approvals_not_supported' });
    expect(removals).toEqual([firing.triggerId]);
  });
  it('FIX75 completes the Happier-owned configured-Agent Goal before detaching its firing trigger', async () => {
    const { removals, firing, workflowAction } = await firingGoalFixture(async () => {
      expect(await h.readGoal()).toMatchObject({ nativeGoalOwner: false,
        workState: { items: [expect.objectContaining({ origin: 'happier', status: 'complete' })] } });
    });
    const h = harness({ happierGoal: true, checks: [{ verdict: 'progress' }, { verdict: 'done' }], workflowAction });
    expect(await h.run(builtin('keep-going'), { automationId: firing.automationId, triggerId: firing.triggerId }, true, 'first-occurrence'))
      .toMatchObject({ state: 'succeeded' });
    await expect(h.readGoal()).resolves.toMatchObject({ nativeGoalOwner: false,
      workState: { items: [expect.objectContaining({ origin: 'happier', title: 'Finish the objective', status: 'complete' })] } });
    expect(removals).toEqual([firing.triggerId]);
    expect(h.events).toEqual(['check', 'continue', 'check']);
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }]);
  });
  it.each(['sentence', 'trigger', 'unreachable', 'neither'] as const)('settles an opinion for %s', async (edit) => {
    const { rows, removals, firing, workflowAction } = await firingGoalFixture();
    const h = harness({ happierGoal: true, checks: [{ verdict: 'done' }], workflowAction,
      completeGoalUnavailable: edit === 'unreachable',
      observeNativeStart: async (_sessionId, request) => {
        if (typeof request.instructions !== 'string' || !request.instructions.includes('Before this goal')) return;
        if (edit === 'sentence') {
          expect(await h.saveGoal({ objective: 'Finish the revised objective' }))
            .toMatchObject({ workState: { items: [{ title: 'Finish the revised objective' }] } });
        }
        if (edit === 'trigger') {
          const row = rows.get(firing.automationId)!;
          rows.set(row.id, { ...row, templateVersion: row.templateVersion + 1,
            triggers: row.triggers.map(trigger => ({ ...trigger, revision: trigger.revision + 1 })) });
        }
      },
    });
    expect(await h.run(builtin('keep-going'), { automationId: firing.automationId, triggerId: firing.triggerId,
      firingTrigger: { automationId: firing.automationId, triggerId: firing.triggerId, expectedRevision: 0 },
      secondOpinion: true }, true, 'first-occurrence'))
      .toMatchObject({ state: 'succeeded' });
    expect(h.store.list().find(row => row.blockId === 'second-opinion' && row.lifecycle === 'completed')?.result)
      .toMatchObject({ verdict: 'agree' });
    expect(await h.readGoal()).toMatchObject({ workState: { items: [{
      title: edit === 'sentence' ? 'Finish the revised objective' : 'Finish the objective',
      status: edit === 'neither' ? 'complete' : 'active',
    }] } });
    expect(removals).toEqual(edit === 'neither' ? [firing.triggerId] : []);
    if (edit !== 'neither') {
      expect(h.store.list().find(row => row.blockId === 'complete-goal')).toMatchObject({
        lifecycle: 'failed',
        reason: { sentence: 'goal_revision_conflict', trigger: 'currentness_conflict', unreachable: 'target_unavailable' }[edit],
      });
      expect(h.store.list()).not.toContainEqual(expect.objectContaining({ blockId: 'detach', lifecycle: 'completed' }));
    }
    expect(rows.get(firing.automationId)?.triggers.map(trigger => trigger.revision))
      .toEqual(edit === 'neither' ? [] : [edit === 'trigger' ? 1 : 0]);
  });
  it.each([
    { target: 'replacement', intent: 'another_round' },
    { target: 'replacement', intent: undefined },
    { target: 'same', intent: 'another_round' },
    { target: 'same for a comparison with the same and changed command', intent: undefined },
    { target: 'same with a returned file', intent: 'another_round', keepEarlier: false },
    { target: 'same with a confirmed predecessor', intent: 'another_round', keepEarlier: false },
    { target: 'same after explicitly keeping the earlier file', intent: 'another_round', keepEarlier: true },
    { target: 'same', intent: undefined },
    { target: 'already kept', intent: 'another_round' },
    { target: 'same without kept', intent: 'another_round' },
    { target: 'same after early end (Stop)', intent: 'another_round', early: 'cancelled' },
    { target: 'same after early end (saved Today-first order)', intent: 'another_round', early: 'cancelled' },
    { target: 'same after early end (failure)', intent: 'another_round', early: 'failed' },
    { target: 'same after early end (interruption)', intent: 'another_round', early: 'interrupted' },
    { target: 'same after early end (before any gain)', intent: 'another_round', early: 'empty' },
    { target: 'same after early end (fresh)', intent: undefined, early: 'cancelled' },
    { target: 'missing commit', intent: 'another_round' },
    { target: 'nothing kept', intent: 'another_round' },
    { target: 'same after a second round keeps nothing', intent: 'another_round',
      third: { stop: false, moved: false, fresh: false } },
    { target: 'same after stopping the second round', intent: 'another_round',
      third: { stop: true, moved: false, fresh: false } },
    { target: 'same for Run again after a second round keeps nothing', intent: 'another_round',
      third: { stop: false, moved: false, fresh: true } },
    { target: 'a replacement after stopping the second round', intent: 'another_round',
      third: { stop: true, moved: true, fresh: false } },
  ] as const)('reopens an experiment on $target with intent $intent', async scenario => {
    const { target, intent } = scenario;
    const third = 'third' in scenario ? scenario.third : undefined;
    const early = 'early' in scenario ? scenario.early : undefined;
    const savedOrder = target === 'same after early end (saved Today-first order)';
    const today = 'a'.repeat(40);
    const kept = 'b'.repeat(40);
    const next = 'c'.repeat(40);
    const priorId = '00000000-0000-4000-8000-000000000ec0';
    const newId = '00000000-0000-4000-8000-000000000ec1';
    const moved = target === 'replacement' || target === 'missing commit' || target === 'nothing kept';
    const nothingKept = target === 'nothing kept' || target === 'same without kept';
    const usesRetained = moved || (intent === 'another_round' && !nothingKept);
    const cannotMeasureRetained = target === 'missing commit';
    const withReport = 'keepEarlier' in scenario;
    const keepEarlier = withReport && scenario.keepEarlier;
    const later = 'd'.repeat(40);
    const retainedRevision = nothingKept ? today : kept;
    const newMachine = moved ? 'other-machine' : workspace.machineId;
    const observed: Array<{ machineId: string; revision: string; value: number }> = [];
    const fallsBack = target === 'same with a confirmed predecessor';
    const comparesCommands = target === 'same for a comparison with the same and changed command';
    const priorSamples = [{ revision: today, value: 9 }, { revision: kept, value: fallsBack ? 2 : 3 },
      ...(withReport ? [{ revision: later, value: fallsBack ? 1.8 : keepEarlier ? 2 : 5 }] : []),
      fallsBack ? { revision: later, value: 2.4 }
        : keepEarlier ? { revision: later, value: 2 } : { revision: kept, value: nothingKept ? 18 : comparesCommands ? 4 : 3 }];
    const gains = [
      { revision: 'e'.repeat(40), value: 7 }, { revision: 'f'.repeat(40), value: 5 }, { revision: kept, value: 3 },
    ];
    const blockedSample = { revision: next, value: 2 };
    const sampleQueue = early ? [priorSamples[0]!, ...(early === 'empty' ? [] : [...gains, blockedSample])] : [...priorSamples];
    const realized: string[] = [];
    let projectHead = today;
    const reports: Array<{ summary: string; deliverables: [{ kind: 'artifact'; artifactId: string; bodyVersion: number }] }> = [];
    const reportHomeUrl = 'https://experiment-returns.test';
    const reportHomeId = 'srv_experiment_returns';
    const priorLesson = 'The cache key must include the currency.';
    const secondLesson = 'Batching prices makes cold reads slower.';
    const rejectedConfirmation = { revision: kept, value: 20 };
    const confirming = Promise.withResolvers<void>();
    const confirmReleased = Promise.withResolvers<void>();
    let round = 1;
    const accountId = 'experiment-starter';
    const withSettings = target === 'same';
    const settings = { coordinationHelperQuietReport: { afterMinutes: 2 } };
    let teamQuietMinutes: number | undefined;
    const builderQuiet: unknown[] = [];
    const reportHome = withReport ? createKeepingArtifactHome(accountId, {}) : undefined;
    const credentials = createRequesterHopFixture({ installed: { accountId: 'installed' }, requester: { accountId },
      foreign: { accountId: 'unrelated' }, sessionId: 'not-the-run-session' }).requester.credentials;
    const encryptedCredentials = { ...credentials, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(41) } };
    const artifactStore = reportHome && createAccountArtifactStore({ credentials: encryptedCredentials, serverIdentityId: reportHomeId,
      getAccountEncryptionMode: async () => 'e2ee' });
    if (reportHome) {
      const currentness = await createAccountSealCurrentnessFixture(encryptedCredentials, reportHomeId);
      const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const { origin, pathname } = new URL(url);
        expect(origin).toBe(reportHomeUrl);
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        return reportHome.handle('GET', pathname, undefined, config);
      });
      const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        const { origin, pathname } = new URL(url);
        expect(origin).toBe(reportHomeUrl);
        expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
        return reportHome.handle('POST', pathname, body, config);
      });
      onTestFinished(() => { get.mockRestore(); post.mockRestore(); });
    }
    const reportSettlement = withReport ? createWorkflowFinalActionReportSettlement({ accountId,
      credentials: encryptedCredentials, serverId: reportHomeId, serverIdentityId: reportHomeId, serverHttpBaseUrl: reportHomeUrl,
      origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'experiment-request', requester: { accountId, serverId: reportHomeId } } },
      buildContext: () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveProjectKey: async () => 'pricing-project',
    }) : undefined;
    const inReportHome = <T>(fn: () => T) => runWithServerHttpBaseUrl({ serverId: reportHomeId, serverApiUrl: reportHomeUrl }, fn);
    const h = harness({
      accountId, noDefaultAgent: true, originalCommittedRevision: today, bypassCommandApprovals: true,
      ...(withSettings ? {
        readWorkflowManagedDefaults: async () => ({
          memberDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 9 } } },
          projectDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } },
          ...(teamQuietMinutes === undefined ? {} : { teamName: 'Engineering', teamDefaults: {
            team: { fixedSettings: { coordinationHelperQuietReport: { afterMinutes: teamQuietMinutes } } }, groups: {},
          } }),
        }),
        observeSessionStart: ({ step, execution }) => {
          if (step.id === 'build') builderQuiet.push(execution.helperQuietReport);
        },
        agentResult: { answers: [{ conditionId: 'page-still-works', status: 'met', reason: 'Opened the pricing page.' }] },
      } : {}),
      ...(early === 'interrupted' ? { beforeInvocationCommit: fact => {
        if (round === 1 && observed.length === 5 && fact.lifecycle === 'completed') throw new WorkflowRuntimeInterruption();
      } } : {}),
      ...(early === 'failed' ? { scmComparison: async ({ source }) => {
        if (round === 1 && source?.kind === 'revisionRange' && source.headOid === next) {
          return { success: false, error: 'Cannot read the fourth revision', errorCode: 'DIFF_UNAVAILABLE' };
        }
        // The workflow compares only the explicitly protected measuring files.
        return { success: true, changedPaths: [] };
      } } : {}),
      settleFinalActionReport: reportSettlement && (input => inReportHome(() => reportSettlement(input))),
      session: async stepId => {
        const answer = { idea: 'Candidate', change: 'Changed the page',
          lesson: round === 1 ? priorLesson : round === 2 ? secondLesson : 'Next lesson' };
        if (!artifactStore || stepId !== 'build' || round !== 1) return answer;
        const summary = `Finished pricing page ${reports.length + 1}`;
        const report = await inReportHome(async () => {
          const header = { title: summary };
          const { artifactId, revision } = await artifactStore.create({ header, body: 'Draft', savedBy: { kind: 'person', accountId } });
          const saved = await artifactStore.update({ artifactId, expectedRevision: revision, header, body: summary,
            savedBy: { kind: 'person', accountId } });
          if (!saved.ok) throw new Error(JSON.stringify(saved));
          return { summary, deliverables: [{ kind: 'artifact', artifactId, bodyVersion: saved.revision.bodyVersion }] } satisfies (typeof reports)[number];
        });
        reports.push(report);
        return { ...answer, report };
      },
      prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
        pathIsDirectory: async () => true,
        inspectLocation: async () => ({ inspection: { rootPath: workspace.directory, committedRevision: projectHead } }),
      }),
      workspaceScm: {
        verifyRecordedWorkspace: async () => 'available',
        realizeWorktree: async ({ baseRef, displayName }) => {
          realized.push(baseRef);
          if ((cannotMeasureRetained || (moved && nothingKept)) && round > 1 && baseRef === kept) {
            throw Object.assign(new Error('missing fixture commit'), { code: 'ref_unavailable' });
          }
          return { directory: '/repo/worktrees/' + displayName, checkoutRootPath: '/repo/worktrees/' + displayName, branchName: displayName };
        },
      },
      machineCommandRun: async (_command, context) => {
        const sample = sampleQueue.shift();
        const machine = context.externalActionTarget;
        if (!sample || machine?.kind !== 'machine') throw new Error('Unexpected measurement');
        observed.push({ machineId: machine.machineId, ...sample });
        if (third?.stop && sample === rejectedConfirmation
          || round === 1 && (early === 'empty' && sample === priorSamples[0] || early === 'cancelled' && sample === blockedSample)) {
          confirming.resolve();
          await confirmReleased.promise;
        }
        return { exitCode: 0, stdout: '', stderr: '', report: { revision: sample.revision, environment: 'browser', runner: machine.machineId,
          reading: { kind: 'value', measure: 'p95', subject: 'price', unit: 's', period: { from: 0, to: 1 },
            value: sample.value, coverage: 'complete' } } };
      },
    });
    const birth = (machineId: string, managedId: string) => ({ homeId: 'home', machineId, managedId });
    const firstBirth = birth(workspace.machineId, 'initial-computer');
    const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default' } as const;
    const projectAccountRowCipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null,
      randomBytes: () => { throw new Error('Plain Account needs no keys'); } });
    const start = async (input: unknown, computer: ReturnType<typeof birth>) => {
      const bound = bindManagedRunStartV1({ ownComputer: true, directory: '/repo',
        workflowRun: WorkflowRunStartRequestV1Schema.parse(input),
      }, computer);
      const target = { kind: 'machine', machineId: bound.project.machineId, project: bound.project } as const;
      const requestId = bound.input.runId;
      if (!requestId) throw new Error('Missing fixture Run ID');
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
        binding: { serverIdentityId: 'home', accountId, custodianAccountId: accountId,
          authentication: { kind: 'account', tokenEpoch: 0 }, machineId: target.machineId, installationId: 'installation',
          requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
          target, admittedMachineRole: 'manage', actionId: WORKFLOW_RUN_START_ACTION_ID_V1 } });
      const response = await h.executeAction(WORKFLOW_RUN_START_ACTION_ID_V1, bound.input, {
        ...ui, actionCaller: { kind: 'host' }, runtimeAccountId: accountId, serverIdentityId: 'home',
        actionRequestId: requestId, externalActionTarget: target, externalActionContinuation: true,
        externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
          accountId, serverId: 'home', accountEncryptionMode: 'plain', projectAccountRowCipher,
          isCurrent: async () => true, readArtifact: async () => null,
        } },
      });
      expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { admission: 'created' } });
    };
    const open = async (runId: string) => {
      const response = await h.executeAction(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false }, ui);
      if (!response.ok) throw new Error(JSON.stringify(response));
      return WorkflowRunGetResultV1Schema.parse(response.result);
    };
    const project = async (run: ReturnType<typeof WorkflowRunGetResultV1Schema.parse>['run']) => {
      const current = await Promise.all(h.store.list().filter(row => row.runId === run.id)
        .map(row => h.store.readInvocationBindingRow(row.recordId)));
      return projectExperimentRun(run, current.flatMap(row => row ? [row] : []));
    };
    const definition = savedOrder ? builtin('improve-through-experiments') : undefined;
    const todayFirst = definition?.blocks.find(block => block.id === 'baseline-repeats');
    const retainedSecond = definition?.blocks.find(block => block.id === 'retained-repeats');
    const opening = definition?.blocks.filter(block => block === todayFirst || block === retainedSecond) ?? [];
    const source = definition && todayFirst && retainedSecond
      ? { kind: 'inline', definition: { ...definition, blocks: definition.blocks.map(block =>
        block === opening[0] ? todayFirst : block === opening[1] ? retainedSecond : block) } } as const
      : { kind: 'catalog', workflow: 'builtin:improve-through-experiments' } as const;
    const inputs = { objective: 'Reduce price page latency', conditions: [{ kind: 'measure', id: 'speed', name: 'Price page latency',
      measure: 'p95', unit: 's', subject: 'price', comparator: 'lt', target: '12', precision: 2,
      mustStay: false, proof: 'self' }, ...(withSettings ? [{ kind: 'qualitative', id: 'page-still-works',
        name: 'Page still works', words: 'The pricing page opens.', mustStay: true, proof: 'independent' }] : [])], measurement: './latency-suite',
    mode: withReport || early ? 'keep_trying' : 'try_one_change', boldness: 'careful',
    maxTries: early ? 4 : withReport ? 2 : 1, maxElapsedMs: 3_600_000,
    ...(early === 'failed' ? { measurementFiles: ['latency-suite'] } : {}) };
    const roleOverrides = [
      { roleId: 'builder', engine: { agentTargetKey: otherEngine } },
      { roleId: 'second_opinion', engine: { agentTargetKey: engine } },
    ];
    await start({ runId: priorId, source, inputs, roleOverrides, ...(withSettings ? { settings } : {}) }, firstBirth);
    const assertQuietSettings = (runId: string) => {
      const expected = { source: 'request', value: { afterMinutes: 2 } };
      expect(builderQuiet.splice(0)).toEqual([expect.objectContaining(expected)]);
      const launches = h.launches.filter(({ request }) => request.intent === 'agent');
      expect(launches.length).toBeGreaterThan(0);
      expect(launches.map(({ request }) => request.tellLeadWhenQuietAfterMs))
        .toEqual(launches.map(() => 120_000));
      h.launches.length = 0;
      const snapshot = h.openRetainedSnapshot(runId);
      for (const id of ['build', ...Object.values(workflowExperimentCheckBlocks)]) {
        expect(snapshot.materializedLeaves.find(leaf => leaf.blockId === id)?.selection.helperQuietReport).toMatchObject(expected);
      }
    };
    const firstRun = h.runRetained(priorId);
    if (early === 'empty' || early === 'cancelled') {
      try {
        await Promise.race([
          confirming.promise,
          firstRun.then((result: unknown) => { throw new Error(`The experiment ended before Stop: ${JSON.stringify(result)}`); }),
        ]);
        const { run } = await open(priorId);
        await expect(h.executeAction(WORKFLOW_RUN_CANCEL_ACTION_ID_V1, { runId: priorId, expectedRevision: run.revision }, ui))
          .resolves.toMatchObject({ ok: true, result: { intent: 'cancel_requested' } });
      } finally {
        confirmReleased.resolve();
      }
    }
    const first = early === 'interrupted' ? undefined : await firstRun;
    if (early === 'interrupted') await expect(firstRun).rejects.toThrow('runtime_interrupted');
    if (early) {
      const opened = await open(priorId);
      expect(observed[0]?.revision).toBe(today);
      expect(opened.run.state).toBe(early === 'empty' ? 'cancelled' : early);
      if (first) expect(first.state).toBe(opened.run.state);
      expect(opened.result).toBeUndefined();
      const evaluated = h.store.list().filter(row => row.runId === priorId && row.blockId === 'evaluate' && row.lifecycle === 'completed');
      expect(evaluated, JSON.stringify(h.store.list().filter(row => row.lifecycle === 'failed').map(row => [row.blockId, row.reason]))).toHaveLength(early === 'empty' ? 0 : 3);
      const continuing = intent === 'another_round' && early !== 'empty';
      const snapshot = h.openRetainedSnapshot(priorId);
      const replay = prepareWorkflowRunStartV1({ definition: snapshot.authoredDefinition, acceptedContext: snapshot,
        replay: { runId: priorId, ...(intent === undefined ? {} : { intent }) } });
      await start({ runId: newId, source: replay.source, inputs: replay.inputs }, firstBirth);
      const context = h.openRetainedSnapshot(newId).inputs[WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1];
      if (intent === 'another_round') {
        const { outcomes } = z.object({ outcomes: z.array(z.object({ invocationRecordId: z.string(), result: z.unknown().optional() })) }).parse(context);
        const carried = new Map(outcomes.map(row => [row.invocationRecordId, row.result]));
        for (const row of evaluated) expect(carried.get(row.recordId)).toEqual(row.result);
      } else {
        expect(context).toBeNull();
      }
      round = 2;
      realized.length = 0;
      const before = observed.length;
      const nextRevision = '1'.repeat(40);
      const todayReading = { revision: today, value: 9 };
      const retainedReading = { revision: kept, value: 3 };
      const starting = !continuing ? [todayReading] : savedOrder ? [todayReading, retainedReading] : [retainedReading, todayReading];
      sampleQueue.push(...starting, ...Array.from({ length: 5 }, () => ({ revision: nextRevision, value: 1 })));
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
      await expect(h.runRetained(newId)).resolves.toMatchObject({ state: 'succeeded' });
      const startingRevisions = starting.map(sample => sample.revision);
      expect(realized.slice(0, starting.length)).toEqual(startingRevisions);
      expect(observed.slice(before, before + starting.length).map(sample => sample.revision)).toEqual(startingRevisions);
      const view = await project(opened.run);
      if (early !== 'empty') {
        expect(view.keptVersion).toMatchObject({ status: 'kept', revision: kept });
        expect(view.best).toBeDefined();
      }
      if (continuing) expect(realized[2]).toBe(kept);
      return;
    }
    expect(first, JSON.stringify(h.store.list().filter(row => row.lifecycle !== 'completed')
      .map(row => ({ blockId: row.blockId, reason: row.reason, issues: row.validationIssues }))))
      .toMatchObject({ state: 'succeeded' });
    if (withSettings) {
      assertQuietSettings(priorId);
      teamQuietMinutes = 15;
    }
    const original = await open(priorId);
    expect(original.run.machineId).toBe(workspace.machineId);
    expect(original.result).toMatchObject({ keptVersion: nothingKept ? { status: 'none' } : { status: 'kept', revision: keepEarlier ? later : kept } });
    if (nothingKept) expect(original.result).not.toHaveProperty(WORKFLOW_CONTINUATION_REVISION_RESULT_V1);
    const oldView = await project(original.run);
    expect(oldView).toMatchObject({
      baselineReadings: [{ reading: { value: 9 }, source: { invocation: { runId: priorId } } }],
    });
    if (fallsBack) {
      expect(oldView.confirmation).toMatchObject({ status: 'did_not_hold', chosen: { source: { revision: later } } });
    }
    if (comparesCommands) {
      expect(oldView.confirmation).toMatchObject({ status: 'held', readings: [{ reading: { value: 4 } }] });
      const versions = [{ revision: next }, { revision: kept,
        invocations: oldView.confirmation!.readings.map(({ source }) => source.invocation) }];
      projectHead = next;
      for (const [runId, measurement, fresh] of [
        [newId, inputs.measurement, false],
        ['00000000-0000-4000-8000-000000000ec2', './other-latency-suite', true],
      ] as const) {
        const before = observed.length;
        sampleQueue.push({ revision: next, value: 2 }, ...(fresh ? [{ revision: kept, value: 7 }] : []));
        await start({ runId, source, inputs: { ...inputs, measurement, mode: 'compare', versions }, roleOverrides }, firstBirth);
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        const result = await h.runRetained(runId);
        expect(result, JSON.stringify(h.store.list().filter(row => row.runId === runId && row.lifecycle !== 'completed')
          .map(row => ({ blockId: row.blockId, reason: row.reason, issues: row.validationIssues }))))
          .toMatchObject({ state: 'succeeded' });
        const compared = await project((await open(runId)).run);
        expect(compared.attempts.find(attempt => attempt.revision === kept)?.readings).toMatchObject([
          { reading: { value: fresh ? 7 : 4 }, source: { invocation: { runId: fresh ? runId : priorId } } },
        ]);
        expect(observed.slice(before).map(({ revision, value }) => ({ revision, value })))
          .toEqual(fresh ? [{ revision: next, value: 2 }, { revision: kept, value: 7 }] : [{ revision: next, value: 2 }]);
      }
      return;
    }
    if (artifactStore) {
      const expectReturned = async (choice: number, runId: string, revision: string) => {
        const { summary, deliverables: [{ artifactId, bodyVersion }] } = reports[choice]!;
        const opened = await open(runId);
        expect(opened.result).toMatchObject({
          [WORKFLOW_FINAL_REPORT_RESULT_V1]: `${summary}\nArtifact, version ${bodyVersion} (Artifact ${artifactId})`,
          [WORKFLOW_CONTINUATION_REVISION_RESULT_V1]: revision,
        });
        // A reader finds the kept version by its measurement, also when a file came back with it.
        const view = await project(opened.run);
        expect(view.attempts.filter(({ readings }) => readings.some(({ source: { invocation } }) =>
          isDeepStrictEqual(invocation, view.best))).map(attempt => attempt.revision)).toEqual([revision]);
        const artifact = await inReportHome(() => artifactStore.read(artifactId));
        expect(readArtifactReturnedV1(artifact?.provenance)).toMatchObject({ bodyVersion, by: { kind: 'workflow_run', id: runId } });
      };
      expect(reports).toHaveLength(2);
      const automatic = keepEarlier ? 1 : 0;
      await expectReturned(automatic, priorId, keepEarlier ? later : kept);
      const unchosen = reports[1 - automatic]!.deliverables[0].artifactId;
      expect(readArtifactReturnedV1((await inReportHome(() => artifactStore.read(unchosen)))?.provenance)).toBeNull();
      if (keepEarlier) {
        const keepId = '00000000-0000-4000-8000-000000000ec7';
        const chosen = oldView.attempts[0]!;
        const versions = [
          { revision: today, invocations: oldView.baselineReadings.map(({ source }) => source.invocation) },
          { revision: kept, invocations: [...chosen.readings.map(({ source }) => source.invocation), chosen.build!.address] },
        ];
        await start({ runId: keepId, source, inputs: { ...inputs, mode: 'compare', keepVersion: kept, versions }, roleOverrides }, firstBirth);
        sampleQueue.push({ revision: kept, value: 3 });
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        const keptEarlier = await h.runRetained(keepId);
        expect(keptEarlier).toMatchObject({ state: 'succeeded' });
        await expectReturned(0, keepId, kept);
        const reopened = await open(keepId);
        expect(reopened.result).toMatchObject({ keptVersion: { status: 'kept', revision: kept },
          confirmationStatus: 'held' });
        expect((await project(reopened.run)).keptVersion).toMatchObject({ confirmationStatus: 'held' });

        const snapshot = h.openRetainedSnapshot(keepId);
        const replay = prepareWorkflowRunStartV1({ definition: snapshot.authoredDefinition, acceptedContext: snapshot,
          replay: { runId: keepId, intent: 'another_round' } });
        await start({ runId: newId, source: replay.source, inputs: replay.inputs }, firstBirth);
        sampleQueue.push({ revision: kept, value: 8 }, { revision: today, value: 14 }, { revision: kept, value: 8 });
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        const continued = await h.runRetained(newId);
        expect(continued).toMatchObject({ state: 'succeeded' });
        const continuedRun = (await open(newId)).run;
        expect((await project(continuedRun)).retainedBaseline).toMatchObject({
          confirmationStatus: 'held', readings: [{ reading: { value: 8 }, source: { revision: kept } }],
        });
        expect(await open(priorId)).toEqual(original);
        return;
      }
    } else {
      expect(original.result).not.toHaveProperty(WORKFLOW_FINAL_REPORT_RESULT_V1);
    }
    const opened = original;
    const snapshot = h.openRetainedSnapshot(priorId);
    const replay = prepareWorkflowRunStartV1({ definition: snapshot.authoredDefinition, acceptedContext: snapshot,
      replay: { runId: priorId, ...(intent === undefined ? {} : { intent }) } });
    if (target === 'already kept') projectHead = kept;
    await start({ runId: newId, source: replay.source, inputs: replay.inputs },
      moved ? birth(newMachine, 'replacement-computer') : firstBirth);
    const admitted = h.openRetainedSnapshot(newId).inputs[WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1];
    expect((admitted as { continuation?: unknown } | null)?.continuation)
      .toEqual(usesRetained ? { revision: retainedRevision, replacementComputer: moved } : undefined);

    const todayOnTarget = { revision: today, value: 14 };
    const retainedOnTarget = { revision: retainedRevision, value: 8 };
    // Between the Project start and the kept reading: replay must reject this apparent gain.
    const nextOnTarget = { revision: next, value: usesRetained && !moved ? 10 : 5 };
    const startingSamples = [retainedOnTarget, todayOnTarget];
    const expected = cannotMeasureRetained ? []
      : usesRetained ? [...startingSamples, nextOnTarget, ...(withReport ? [nextOnTarget] : []), third ? rejectedConfirmation : !moved ? retainedOnTarget : nextOnTarget]
        : [todayOnTarget, nextOnTarget, nextOnTarget];
    sampleQueue.push(...expected);
    realized.length = 0;
    round = 2;
    await h.store.commitFrontier({ nextBlockOrdinal: 0 });
    const second = h.runRetained(newId);
    if (third?.stop) {
      try {
        await Promise.race([
          confirming.promise,
          second.then(result => { throw new Error(`Round two ended before confirmation: ${JSON.stringify(result)}`); }),
        ]);
        const { run } = await open(newId);
        await expect(h.executeAction(WORKFLOW_RUN_CANCEL_ACTION_ID_V1, { runId: newId, expectedRevision: run.revision }, ui))
          .resolves.toMatchObject({ ok: true, result: { intent: 'cancel_requested' } });
      } finally {
        confirmReleased.resolve();
      }
      await expect(second).resolves.toMatchObject({ state: 'cancelled' });
    } else {
      await second;
    }
    if (withSettings) assertQuietSettings(newId);
    expect(observed).toEqual([
      ...priorSamples.map(row => ({ machineId: workspace.machineId, ...row })),
      ...expected.map(row => ({ machineId: newMachine, ...row })),
    ]);
    expect(await open(priorId)).toEqual(opened);
    const reopened = await open(newId);
    if (artifactStore) {
      expect(reopened.result).not.toHaveProperty(WORKFLOW_FINAL_REPORT_RESULT_V1);
      const { artifactId, bodyVersion } = reports[0]!.deliverables[0];
      const artifact = await inReportHome(() => artifactStore.read(artifactId));
      expect(readArtifactReturnedV1(artifact?.provenance)).toMatchObject({ bodyVersion, by: { kind: 'workflow_run', id: priorId } });
    }
    expect(await project(opened.run)).toEqual(oldView);
    const newView = await project(reopened.run);
    expect(newView).toMatchObject({ machineId: newMachine,
      baselineReadings: cannotMeasureRetained ? [] : [{ reading: { value: 14 }, source: { invocation: { runId: newId } } }] });
    if (usesRetained && !cannotMeasureRetained) {
      expect(newView.retainedBaseline?.readings).toMatchObject([
        { reading: { value: 8 }, source: { revision: retainedRevision, invocation: { runId: newId } } },
      ]);
    }
    if (!usesRetained) expect(newView.retainedBaseline).toBeUndefined();
    if (cannotMeasureRetained) {
      expect(realized).toEqual([kept]);
      expect(reopened.result).toBeUndefined();
      expect(newView.attempts).toEqual([]);
      expect(newView.retainedBaseline?.step.reason).toMatchObject({ code: 'committed_revision_unavailable' });
      expect(h.sessionInputs.filter(row => row.stepId === 'build')).toHaveLength(1);
    } else {
      const startingRevisions = usesRetained ? [...startingSamples.map(sample => sample.revision), retainedRevision] : [today, today];
      expect(realized.slice(0, startingRevisions.length)).toEqual(startingRevisions);
      const nextBuild = h.sessionInputs.filter(row => row.stepId === 'build')[withReport ? 2 : 1]?.text;
      if (intent === 'another_round') expect(nextBuild).toContain(priorLesson);
      else expect(nextBuild).not.toContain(priorLesson);
      if (usesRetained && !moved) expect(newView.attempts).toHaveLength(withReport ? 2 : 1);
      if (third?.stop) {
        expect(reopened).toMatchObject({ run: { machineId: newMachine, state: 'cancelled' } });
        expect(reopened.result).toBeUndefined();
      } else {
        expect(reopened).toMatchObject({ run: { machineId: newMachine, state: 'succeeded' },
          result: { keptVersion: third ? { status: 'none' } : { status: 'kept', revision: usesRetained && !moved ? kept : next } } });
        if (third) expect(reopened.result).not.toHaveProperty('continuationRevision');
      }
    }

    if (third) {
      const thirdId = '00000000-0000-4000-8000-000000000ec2';
      const secondSnapshot = h.openRetainedSnapshot(newId);
      const again = prepareWorkflowRunStartV1({ definition: secondSnapshot.authoredDefinition, acceptedContext: secondSnapshot,
        replay: { runId: newId, ...(third.fresh ? {} : { intent: 'another_round' }) } });
      const computer = third.moved ? birth('other-machine', 'replacement-computer') : firstBirth;
      await start({ runId: thirdId, source: again.source, inputs: again.inputs }, computer);

      const thirdStart = third.fresh ? [todayOnTarget] : startingSamples;
      const thirdSamples = [...thirdStart, { revision: next, value: 5 }, { revision: next, value: 5 }];
      sampleQueue.push(...thirdSamples);
      round = 3;
      realized.length = 0;
      const beforeThird = observed.length;
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
      await expect(h.runRetained(thirdId)).resolves.toMatchObject({ state: 'succeeded' });
      const thirdResult = await open(thirdId);
      const thirdView = await project(thirdResult.run);
      if (third.fresh) {
        expect(thirdView.retainedBaseline).toBeUndefined();
      } else {
        expect(thirdView.retainedBaseline?.readings).toMatchObject([
          { reading: { value: 8 }, source: { revision: kept, invocation: { runId: thirdId } } },
        ]);
      }
      expect(observed.slice(beforeThird)).toEqual(thirdSamples.map(row => ({ machineId: computer.machineId, ...row })));
      const thirdRevisions = [...thirdStart.map(sample => sample.revision), third.fresh ? today : kept];
      expect(realized.slice(0, thirdRevisions.length)).toEqual(thirdRevisions);
      const thirdBuild = h.sessionInputs.filter(row => row.stepId === 'build')[2]?.text;
      if (third.fresh) expect(thirdBuild).not.toContain(secondLesson);
      else expect(thirdBuild).toContain(secondLesson);
    }

    if (target === 'replacement' && intent === 'another_round') {
      const replacementRun = h.openRetainedSnapshot(newId);
      const again = prepareWorkflowRunStartV1({ definition: replacementRun.authoredDefinition, acceptedContext: replacementRun,
        replay: { runId: newId } });
      const againId = '00000000-0000-4000-8000-000000000ec2';
      await start({ runId: againId, source: again.source, inputs: again.inputs }, birth(newMachine, 'replacement-computer'));
      expect(h.openRetainedSnapshot(againId).inputs[WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1]).toBeNull();
    }
  // Plays up to three whole experiments with real Git worktrees: 32 to 53 seconds on a busy computer.
    // Three whole rounds with restarts: 50 s on a free computer, up to 100 s on a busy one.
  }, 240_000);

  it('preserves Account-mode rate limiting while reading a Workflow Run', async () => {
    const credentials = createRequesterHopFixture({ installed: { accountId: 'installed' },
      requester: { accountId: 'rate-limited-workflow-reader', storedSession: true },
      foreign: { accountId: 'foreign' }, sessionId: 'origin' }).requester.credentials;
    const cli = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'cli-global', mode: 'plain',
      ctx: null, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://rate-limited-home.test',
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true }, automations: { enabled: true } } }) }),
    });
    const rateLimit = Object.assign(new Error('Too many requests'), { response: { status: 429, headers: { 'retry-after': '5' } } });
    const httpGet = vi.spyOn(axios, 'get').mockRejectedValue(rateLimit);
    const runId = '00000000-0000-4000-8000-000000000ec0';
    const h = harness({ accountId: 'rate-limited-workflow-reader' });
    h.retainSnapshot(runId, await accepted({ version: 1, defaults: {}, inputs: [],
      blocks: [{ kind: 'action', id: 'check', actionId: 'machines.command.run',
        input: { command: { kind: 'literal', value: './latency-suite' } } }] }));
    const httpPost = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(url).toBe('https://rate-limited-home.test' + WORKFLOW_RUN_STORAGE_HTTP_PATH);
      return { status: 200, data: await h.executeHomeStorage(typeof body === 'string' ? JSON.parse(body) : body) };
    });
    onTestFinished(() => { httpGet.mockRestore(); httpPost.mockRestore(); });
    const { classifyServerEndpointError } = await import('@/api/client/classifyServerEndpointError');
    const outcome = await cli.workflowAction!({ actionId: 'workflow.run.get',
      input: { runId, includeUsage: false },
      context: { surface: 'cli', authority: 'present_user' },
    });
    expect(outcome).toMatchObject({ ok: false, errorCode: 'storage_unavailable', failureCause: { httpStatus: 429 } });
    if ('failureCause' in outcome) {
      expect(classifyServerEndpointError(outcome.failureCause)).toMatchObject({ kind: 'rate_limited', statusCode: 429, retryable: true });
    }
  });

  it('keeps four experiment invocation reads open through the same Account-mode outage', async () => {
    const accountId = 'experiment-starter';
    const credentials = createRequesterHopFixture({ installed: { accountId: 'installed' },
      requester: { accountId, storedSession: true }, foreign: { accountId: 'foreign' }, sessionId: 'origin' }).requester.credentials;
    const readers = ['peer-lessons', 'settle-candidate', 'independent-check', 'confirm'];
    const failCurrentnessRequests = Promise.withResolvers<void>();
    const controller = new AbortController();
    const readersAtHome = new Set<string>();
    let homeAway = true;
    let measurements = 0;
    type Connection = ReturnType<HomeReadConnection['read']>;
    let connection: Connection = { phase: 'online', failure: null, lastConnectedAt: 1 };
    const listeners = new Set<(state: Connection) => void>();
    const publishConnection = (state: Connection) => {
      connection = state;
      listeners.forEach(listener => listener(state));
    };
    const homeReadConnection: HomeReadConnection = {
      read: () => connection,
      subscribe(listener) {
        listeners.add(listener);
        listener(connection);
        if (connection.phase === 'offline') {
          setImmediate(() => {
            homeAway = false;
            publishConnection({ phase: 'online', failure: null, lastConnectedAt: 2 });
          });
        }
        return () => { listeners.delete(listener); };
      },
    };
    const cli = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'cli-global', mode: 'plain',
      ctx: null, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://walk7.test',
      workflowHomeReadConnection: homeReadConnection,
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true }, automations: { enabled: true } } }) }),
    });
    const fixtures = new Map<string, ReturnType<typeof harness>>();
    const httpGet = vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(url).toBe('https://walk7.test/v1/account/encryption/currentness');
      if (homeAway) {
        await failCurrentnessRequests.promise;
        // The actual Account transport wraps a request that gives up while the Home is away.
        throw Object.assign(new Error('Account-mode HTTP request timed out'), { code: 'ECONNABORTED' });
      }
      return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 1 } };
    });
    const httpPost = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(url).toBe('https://walk7.test' + WORKFLOW_RUN_STORAGE_HTTP_PATH);
      const operation = typeof body === 'string' ? JSON.parse(body) : body;
      const h = fixtures.get(operation.runId);
      if (!h) throw new Error('Unrecognized Run: ' + operation.runId);
      return { status: 200, data: await h.executeHomeStorage(operation) };
    });
    onTestFinished(() => { controller.abort(); httpGet.mockRestore(); httpPost.mockRestore(); });
    const phases = [
      { phase: 'peer_lessons' },
      { phase: 'settle_candidate', plan: { revision: 'a'.repeat(40), conditions: [] } },
      { phase: 'collect_compared_check', index: 0 },
      { phase: 'confirm', selection: { conditions: [], repeats: 1, command: './latency-suite', reset: '',
        samples: [], explicitlyChosen: false, measurementSource: 'agreed',
        incumbent: { readings: [], round: 0, verdict: { revision: 'experiment', status: 'not_known', conditions: [] } },
        baseline: [] } },
    ] satisfies WorkflowJsonValue[];
    const runs = await Promise.all(readers.map(async (id, index) => {
      const runId = '00000000-0000-4000-8000-000000000ec' + index;
      const snapshot = await accepted({
        version: 1, defaults: {}, inputs: [],
        blocks: [
          ...(index === 0 ? [{ kind: 'action' as const, id: 'baseline', actionId: 'machines.command.run',
            input: { command: { kind: 'literal' as const, value: './latency-suite' } } }] : []),
          { kind: 'action', id, actionId: WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1,
            input: Object.fromEntries(Object.entries(phases[index]!).map(([key, value]) => [key, { kind: 'literal', value }])) },
        ],
      });
      const h = harness({ accountId, bypassCommandApprovals: true, homeReadConnection,
        readWorkflowAction: async args => {
          expect(args.actionId).toBe('workflow.run.invocations.list');
          if (!readersAtHome.has(id) && readersAtHome.add(id).size === readers.length) {
            publishConnection({ phase: 'offline', failure: null });
            failCurrentnessRequests.resolve();
          }
          return await cli.workflowAction!(args);
        },
        machineCommandRun: async () => {
          measurements++;
          return { exitCode: 0, stdout: '100 ms', stderr: '' };
        },
      });
      fixtures.set(runId, h);
      h.retainSnapshot(runId, snapshot);
      return { h, id, run: h.runRetained(runId, controller) };
    }));
    const settled = await Promise.all(runs.map(async ({ h, id, run }) => ({
      id, result: await run, row: h.store.list().find(row => row.blockId === id),
    })));
    expect([...readersAtHome].sort()).toEqual([...readers].sort());
    expect(httpGet).toHaveBeenCalled();
    expect(settled.map(({ id, result, row }) => [id, result.state, row?.lifecycle])).toEqual(
      readers.map(id => [id, 'succeeded', 'completed']));
    expect(runs[0]!.h.store.list().find(row => row.blockId === 'baseline')).toMatchObject({ lifecycle: 'completed' });
    expect(measurements).toBe(1);
  });

  it.each(['finish', 'restart', 'stop', 'step stop', 'home-reconnect', 'peer-refusal'] as const)('builds three different Big steps ideas in one round: %s', async scenario => {
    const peerOutage = scenario === 'home-reconnect';
    const peerRefusal = scenario === 'peer-refusal';
    const finishRound = scenario === 'finish' || peerOutage || peerRefusal;
    let connection = { phase: 'online' as 'online' | 'offline', failure: null, lastConnectedAt: 1 };
    const listeners = new Set<(state: typeof connection) => void>();
    const homeReadConnection = {
      read: () => connection,
      subscribe(listener: (state: typeof connection) => void) {
        listeners.add(listener);
        listener(connection);
        return () => { listeners.delete(listener); };
      },
    };
    let failedReads = 0;
    let interruptedPeer: string | undefined;
    const ideas = ['Batch the requests', 'Stream the small result', 'Index published prices'];
    const followUps = ['Delay the refresh', 'Reuse the last preview'];
    const collection = [...ideas, ...followUps].map((name, index) => ({
      name, reason: `Reason for ${name}`, group: index < 3 ? 'Send less' : 'Do it later',
    }));
    const builds: string[] = [];
    const slow = Promise.withResolvers<void>();
    const measuringFirst = Promise.withResolvers<void>();
    const interruption = new AbortController();
    const snapshots = () => h.store.list().filter(row => row.blockId === 'first-reading' && row.lifecycle === 'completed');
    let waitingSlow = false;
    let stoppedSessionId: string | undefined;
    let sample = 0;
    let activeMeasurements = 0;
    let simultaneousMeasurements = 0;
    let session = 0;
    const runId = '00000000-0000-4000-8000-000000000ecb';
    const h = harness({
      originalCommittedRevision: 'a'.repeat(40),
      bypassCommandApprovals: true,
      ...(peerOutage || peerRefusal ? {
        homeReadConnection,
        beforeWorkflowStorage: operation => {
          if (operation.operation !== 'invocations.list' || !operation.invocationId) return;
          const peerReading = h.store.list().find(row => row.recordId === operation.invocationId
            && row.blockId === 'peer-lessons' && row.lifecycle === 'admitting');
          const item = peerReading?.path.scope.at(-1);
          if (!interruptedPeer && peerReading && (!peerRefusal || (item?.kind === 'iteration' && item.index === 1))) {
            interruptedPeer = peerReading.recordId;
            if (peerRefusal) throw Object.assign(new Error('Home refused the read'), { response: { status: 403 } });
            connection = { ...connection, phase: 'offline' };
            listeners.forEach(listener => listener(connection));
            setImmediate(() => {
              connection = { ...connection, phase: 'online', lastConnectedAt: 2 };
              listeners.forEach(listener => listener(connection));
            });
          }
          if (connection.phase === 'offline' && operation.invocationId === interruptedPeer) {
            failedReads++;
            throw Object.assign(new Error('Home stopped'), { code: 'ECONNREFUSED' });
          }
        },
      } : {}),
      freshSessionId: () => `candidate-session-${++session}`,
      onFreshSessionStart: () => {},
      ...(scenario === 'restart' ? { onInvocationCommitted: row => {
        if (row.blockId === 'first-reading' && row.lifecycle === 'completed'
          && snapshots().length === 2) interruption.abort();
      } } : {}),
      workspaceScm: {
        verifyRecordedWorkspace: async () => 'available',
        realizeWorktree: async ({ displayName }) => ({
          directory: '/repo/worktrees/' + displayName, checkoutRootPath: '/repo/worktrees/' + displayName, branchName: displayName,
        }),
      },
      reply: (sessionId, stepId) => scenario === 'step stop' && stepId === 'build' && sessionId === stoppedSessionId
        ? { kind: 'cancelled', stoppedByPerson: true }
        : undefined,
      session: async (id, input) => {
        if (id === 'rank-ideas') return { ideas: scenario === 'finish' ? collection : collection.slice(0, 3) };
        if (id === 'refine') return { idea: ideas[1], change: 'A refined version', lesson: 'Use only published prices' };
        const idea = ideas.find(value => input.text.includes(value) && !builds.includes(value)) ?? (scenario === 'finish' && followUps.every(value => input.text.includes(value)) ? followUps[0] : 'Small follow-up');
        builds.push(idea);
        if (idea === ideas[1]) {
          waitingSlow = true;
          await (finishRound ? measuringFirst.promise : slow.promise);
        }
        // A bad Agent result settles as a failed build before any measurement.
        if (idea === ideas[2]) return {};
        return { idea, change: 'Fix the read path', lesson: `Lesson for ${idea}` };
      },
      machineCommandRun: async () => {
        const index = sample++;
        simultaneousMeasurements = Math.max(simultaneousMeasurements, ++activeMeasurements);
        if (finishRound && index === 1) {
          measuringFirst.resolve();
          await vi.waitFor(() => expect(h.store.list().filter(row => row.blockId === 'build'
            && row.lifecycle === 'completed')).toHaveLength(2));
        }
        if (finishRound && index === 2) {
          await vi.waitFor(() => expect(snapshots().map(row => row.result)).toContainEqual(
            expect.objectContaining({ idea: ideas[0], deadEnd: false })));
        }
        activeMeasurements--;
        return { exitCode: 0, stdout: '', stderr: '', report: {
          revision: Math.min(10 + index, 15).toString(16).repeat(40),
          environment: 'browser', runner: workspace.machineId,
          reading: { kind: 'value', measure: 'p95', subject: 'price', unit: 's',
            period: { from: 0, to: 1 }, value: index === 0 ? 10 : 7, coverage: 'complete' },
        } };
      },
    });
    const snapshot = await accepted(builtin('improve-through-experiments'), {
      objective: 'Reduce price page latency', measurement: './latency-suite',
      conditions: [{ kind: 'measure', id: 'speed', name: 'Page latency', measure: 'p95', unit: 's',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }],
      // Two real rounds took 70–97 seconds on loaded workers.
      mode: 'keep_trying', boldness: 'big_steps', maxTries: 4, maxElapsedMs: 3_600_000,
    });
    h.retainSnapshot(runId, snapshot);
    const running = scenario === 'restart'
      ? h.runAccepted(snapshot, true, runId, interruption.signal).catch(error => {
        if (!(error instanceof Error) || error.message !== 'runtime_interrupted') throw error;
        return { state: 'interrupted' as const };
      }) : h.runRetained(runId);
    const overlapped = vi.waitFor(() => {
        expect(waitingSlow).toBe(true);
        expect(snapshots().map(row => row.result)).toEqual(expect.arrayContaining([
          expect.objectContaining({ idea: ideas[0], deadEnd: false }),
          expect.objectContaining({ idea: ideas[2], deadEnd: true }),
        ]));
      }, { timeout: 10_000 });
    try {
      await Promise.race([
        overlapped,
        running.then(result => {
          if (scenario === 'restart' && result.state === 'interrupted') return overlapped;
          throw new Error(`The round ended before both peer results settled: ${JSON.stringify(result)}`);
        }),
      ]);
      if (scenario === 'step stop') {
        stoppedSessionId = h.sessionInputs.find(input => input.stepId === 'build' && input.text.includes(ideas[1]!))?.sessionId;
        expect(stoppedSessionId).toBeDefined();
      }
      if (scenario === 'stop') {
        const ui: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
          runtimeAccountId: 'account', serverId: 'home', bypassApprovals: true };
        await expect(h.executeAction(WORKFLOW_RUN_CANCEL_ACTION_ID_V1, { runId, expectedRevision: 1 }, ui))
          .resolves.toMatchObject({ ok: true, result: { intent: 'cancel_requested' } });
      }
    } finally {
      measuringFirst.resolve();
      slow.resolve();
    }
    if (scenario === 'stop') {
      await expect(running).resolves.toMatchObject({ state: 'cancelled' });
      expect(h.store.list().filter(row => row.blockId === 'evaluate' && row.lifecycle === 'completed')).toEqual([]);
      expect(builds).toHaveLength(3);
      return;
    }
    if (scenario === 'step stop') {
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
      expect(h.store.list().filter(row => row.blockId === 'build' && row.reason === 'stopped_by_person'))
        .toEqual([expect.objectContaining({ lifecycle: 'failed' })]);
      expect(h.store.list().some(row => row.blockId === 'evaluate' && row.lifecycle === 'completed')).toBe(true);
      expect(h.sessionInputs.some(input => input.stepId === 'refine' && input.sessionId === stoppedSessionId)).toBe(false);
      return;
    }
    if (scenario === 'restart') {
      expect(await running).toMatchObject({ state: 'interrupted' });
      const saved = snapshots().map(row => row.recordId);
      await expect(h.runRetained(runId)).resolves.toMatchObject({ state: 'succeeded' });
      expect(snapshots().map(row => row.recordId)).toEqual(expect.arrayContaining(saved));
    } else {
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
    }
    if (peerOutage) {
      expect(failedReads).toBeGreaterThan(0);
      expect(h.store.list().find(row => row.recordId === interruptedPeer)).toMatchObject({
        blockId: 'peer-lessons', lifecycle: 'completed',
      });
      expect(h.store.list().filter(row => row.lifecycle === 'outcome_uncertain')).toEqual([]);
    }
    const rounds = h.store.list().filter(row => row.blockId === 'evaluate' && row.lifecycle === 'completed');
    expect(rounds.map(row => row.result)).toMatchObject([{ versionsTried: 3 }, { versionsTried: 4 }]);
    if (scenario === 'finish') {
      expect(rounds.map(row => row.result)).toMatchObject([
        { remainingIdeas: collection.slice(3) }, { remainingIdeas: collection.slice(4) },
      ]);
      expect(builds.at(-1)).toBe(followUps[0]);
    }
    expect(builds).toEqual(expect.arrayContaining(ideas));
    expect(builds.filter(idea => idea === ideas[0] || idea === ideas[2])).toHaveLength(2);
    expect(new Set(builds)).toHaveProperty('size', 4);
    if (peerRefusal) {
      expect(h.store.list().find(row => row.recordId === interruptedPeer)).toMatchObject({
        blockId: 'peer-lessons', lifecycle: 'failed', reason: 'run_access_denied',
      });
      expect(rounds[0]?.result).toMatchObject({
        readings: expect.arrayContaining([expect.objectContaining({ reading: expect.objectContaining({ kind: 'value' }) })]),
        recentLessons: expect.arrayContaining([expect.stringContaining('run_access_denied')]),
      });
      return;
    }
    const buildInputs = h.sessionInputs.filter(input => input.stepId === 'build');
    expect(new Set(buildInputs.map(input => input.sessionId))).toHaveProperty('size', 4);
    const slowBuild = buildInputs.find(input => input.text.includes(ideas[1]!));
    expect(simultaneousMeasurements).toBe(1);
    const slowRefinement = h.sessionInputs.find(input => input.stepId === 'refine' && input.sessionId === slowBuild?.sessionId);
    expect(slowRefinement?.text).toContain(`Lesson for ${ideas[0]}`);
    expect(slowRefinement?.text).toContain(ideas[2]);
    expect(slowRefinement?.text).toContain('deadEnd');
    expect(h.sessionInputs.find(input => input.stepId === 'build' && input.sessionId === slowBuild?.sessionId)?.text)
      .not.toContain(ideas[0]);
  }, 120_000);

  it('fills the ideas board while the read-only step still looks for ideas, and only from that step', async () => {
    const draft = 'workflow.run.invocations.publish_draft';
    const ideas = ['Batch the requests', 'Stream the small result', 'Index published prices']
      .map(name => ({ name, reason: 'Reduce repeated work', group: 'Send less' }));
    const runId = '00000000-0000-4000-8000-000000000ecc';
    let sessions = 0;
    let samples = 0;
    const boards: unknown[] = [];
    // Only the daemon's transport is a fixture: the Session's tools, its permission, the Action executor and the Run owner are real.
    const asReadOnlySession = async <Result,>(sessionId: string, use: (call: (actionId: ActionId, input: unknown) => Promise<unknown>) => Promise<Result>) => {
      const causalPermissionAuthority = { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } as const;
      const daemon = await createSessionDaemonAuthorityFixture({ sessionId, agentStartPolicy: accountSettingsParse({}),
        execute: operation => h.executeAction(operation.actionId, operation.input, { surface: 'agent', authority: 'account_automation',
          serverId: 'home', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }) });
      const runtime = createHappierMcpServer({ sessionId, getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.example.test' }),
        rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
        updateMetadata() {}, getMetadataSnapshot: () => createTestMetadata({ permissionMode: 'read-only' }), getWorkDepth: () => 0,
        getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
          features: { automations: { enabled: true }, workflows: { enabled: true } }, capabilities: {} }) }),
        getActiveTurnPermissionWitness: () => ({ turnId: 'turn', causalPermissionAuthority }),
        getActiveTurnAdmissionWitness: () => ({ turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1],
          callerPermissionMode: 'read-only', causalPermissionAuthority, agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }),
      }, { sessionInputVia: 'action', credentials: null, sessionCredentials: credentials, accountSettings: accountSettingsParse({}) });
      try {
        return await use((actionId, input) => runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } }));
      } finally { await runtime.mcp.close(); await daemon.close(); }
    };
    const readBoard = async () => {
      const row = h.store.list().find(candidate => candidate.blockId === 'rank-ideas')!;
      const read = await h.executeAction('workflow.run.invocations.get', { runId, invocationId: row.recordId }, { surface: 'ui', authority: 'present_user' });
      if (!read.ok) throw new Error(JSON.stringify(read));
      return WorkflowInvocationGetResultV1Schema.parse(read.result).invocation.progress;
    };
    const h = harness({
      originalCommittedRevision: 'a'.repeat(40), bypassCommandApprovals: true,
      freshSessionId: () => `candidate-session-${++sessions}`,
      onFreshSessionStart: () => {},
      workspaceScm: {
        verifyRecordedWorkspace: async () => 'available',
        realizeWorktree: async ({ displayName }) => ({
          directory: '/repo/worktrees/' + displayName, checkoutRootPath: '/repo/worktrees/' + displayName, branchName: displayName,
        }),
      },
      session: async (id, input, step): Promise<JsonValue> => {
        if (id !== 'rank-ideas') return { idea: ideas[0]!.name, change: 'Change the read path', lesson: 'The reading stayed the same' };
        expect(step.execution.permissionMode).toBe('read-only');
        const { sessionId } = h.sessionInputs.at(-1)!;
        // The Agent has only what its prompt says.
        const target = JSON.parse(/publish_draft using (\{.*?\}\}) and value/.exec(input.text)![1]!) as { runId: string; invocation: { recordId: string } };
        const execution = h.store.list().find(row => row.recordId === target.invocation.recordId)?.execution;
        expect(execution).toMatchObject({ kind: 'session', sessionId });
        const publish = (call: (actionId: ActionId, input: unknown) => Promise<unknown>, expectedContentRevision: string, value: unknown, actionId: ActionId = draft) =>
          call(actionId, { ...target, expectedContentRevision, value, ...(actionId === draft ? {} : { mode: 'use_result' }) });
        const contentRevision = h.store.list().find(row => row.recordId === target.invocation.recordId)!.contentRevision!;
        const next = await asReadOnlySession(sessionId, async call => {
          const first = await publish(call, contentRevision, { ideas: ideas.slice(0, 1) });
          expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { invocation: { index: { id: target.invocation.recordId } } } });
          boards.push((await readBoard()).provisionalResult);
          const revision = (first as { result: { invocation: { index: { contentRevision: string } } } }).result.invocation.index.contentRevision;
          expect(await publish(call, revision, { ideas })).toMatchObject({ ok: true });
          boards.push((await readBoard()).provisionalResult);
          const current = h.store.list().find(row => row.recordId === target.invocation.recordId)!.contentRevision!;
          expect(await publish(call, current, { ideas: [] }, 'workflow.run.invocations.complete_review'))
            .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
          return current;
        });
        await asReadOnlySession('ordinary-session', async call => {
          expect(await publish(call, next, { ideas: [] })).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
        });
        boards.push((await readBoard()).provisionalResult);
        return { ideas };
      },
      machineCommandRun: async () => ({ exitCode: 0, stdout: '', stderr: '', report: {
        revision: (++samples).toString(16).repeat(40), environment: 'browser', runner: workspace.machineId,
        reading: { kind: 'value', measure: 'p95', subject: 'price', unit: 's', period: { from: 0, to: 1 }, value: 10, coverage: 'complete' },
      } }),
    });
    h.retainSnapshot(runId, await accepted(builtin('improve-through-experiments'), {
      objective: 'Reduce price page latency', measurement: './latency-suite',
      conditions: [{ kind: 'measure', id: 'speed', name: 'Page latency', measure: 'p95', unit: 's',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }],
      mode: 'keep_trying', boldness: 'big_steps', strikes: 1, maxTries: 3, maxElapsedMs: 3_600_000,
    }));
    expect(await h.runRetained(runId)).toMatchObject({ state: 'succeeded' });
    expect(boards).toEqual([{ ideas: ideas.slice(0, 1) }, { ideas }, { ideas }]);
    expect((await readBoard()).result).toEqual({ ideas });
  }, 120_000);

  it('offers the remaining Big steps ideas without ranking again when one version is left at a different beginning', async () => {
    const ideas = ['Batch the requests', 'Stream the small result', 'Index published prices', 'Delay the refresh', 'Reuse the last preview']
      .map(name => ({ name, reason: 'Reduce repeated work', group: 'Send less' }));
    const built = new Set<string>();
    let sample = 0;
    const h = harness({
      originalCommittedRevision: 'a'.repeat(40),
      bypassCommandApprovals: true,
      workspaceScm: {
        verifyRecordedWorkspace: async () => 'available',
        realizeWorktree: async ({ displayName }) => ({
          directory: '/repo/worktrees/' + displayName, checkoutRootPath: '/repo/worktrees/' + displayName, branchName: displayName,
        }),
      },
      session: async (id, input) => {
        if (id === 'rank-ideas') return { ideas };
        const idea = ideas.find(({ name }) => input.text.includes(name) && !built.has(name))?.name ?? 'Another change';
        if (id === 'build') built.add(idea);
        return { idea, change: 'Change the read path', lesson: 'The reading stayed the same' };
      },
      machineCommandRun: async () => ({
        exitCode: 0, stdout: '', stderr: '', report: {
          revision: (++sample).toString(16).repeat(40),
          environment: 'browser', runner: workspace.machineId,
          reading: { kind: 'value', measure: 'p95', subject: 'price', unit: 's',
            period: { from: 0, to: 1 }, value: 10, coverage: 'complete' },
        },
      }),
    });
    const outcome = await h.run(builtin('improve-through-experiments'), {
      objective: 'Reduce price page latency', measurement: './latency-suite',
      conditions: [{ kind: 'measure', id: 'speed', name: 'Page latency', measure: 'p95', unit: 's',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }],
      // Leave time for the different-beginning round after the first three versions.
      mode: 'keep_trying', boldness: 'big_steps', strikes: 1, maxTries: 4, maxElapsedMs: 3_600_000,
    });

    expect(outcome).toMatchObject({ state: 'succeeded' });
    const rules = h.store.list().filter(row => row.blockId === 'what-counts-now' && row.lifecycle === 'completed');
    expect(rules.at(-1)?.result).toMatchObject({ differentBeginning: true, versionCount: 1 });
    expect(h.sessionInputs.filter(input => input.stepId === 'rank-ideas')).toHaveLength(1);
    const builds = h.sessionInputs.filter(input => input.stepId === 'build');
    expect(builds).toHaveLength(4);
    expect(builds.at(-1)?.text).toContain(ideas[3]!.name);
    expect(builds.at(-1)?.text).toContain(ideas[4]!.name);
    const rounds = h.store.list().filter(row => row.blockId === 'evaluate' && row.lifecycle === 'completed');
    expect(rounds.map(row => row.result)).toMatchObject([
      { versionsTried: 3, remainingIdeas: ideas.slice(3) },
      { versionsTried: 4, remainingIdeas: ideas.slice(4) },
    ]);
  }, 120_000);

  it.each([
    { scenario: 'past a rejected try' },
    { scenario: 'past a rejected try after restart', restart: true },
    { scenario: 'without a foreign Session when replay starts a new round', replayCut: 'what-counts-now' },
    { scenario: 'without a foreign Session when replay starts at the builder', replayCut: 'build' },
    { scenario: 'without a Session after a failed builder', builderFails: true },
  ])('carries the Careful conversation $scenario', async ({ restart, replayCut, builderFails }) => {
    const directory = await mkdtemp(join(tmpdir(), 'careful-conversation-'));
    onTestFinished(() => rm(directory, { force: true, recursive: true }));
    runGit(directory, ['init', '-b', 'main']);
    const commit = async (cwd: string, value: string) => {
      await writeFile(join(cwd, 'version.txt'), value);
      runGit(cwd, ['add', 'version.txt']);
      runGit(cwd, ['-c', 'user.name=Builder', '-c', 'user.email=builder@example.test', 'commit', '-m', value]);
      return runGit(cwd, ['rev-parse', 'HEAD']).trim();
    };
    const original = await commit(directory, 'original');
    const git = createGitWorkflowWorkspaceTestDependencies();
    const turns: Array<{ sessionId: string; directory: string; basis: string; content: string; revision: string }> = [];
    const transcripts = new Map<string, string>();
    const sessionBirths = new Map<string, { runId: string; creationKey: string }>();
    const serverId = 'home';
    const runId = '00000000-0000-4000-8000-000000000ecb';
    const replayRunId = '00000000-0000-4000-8000-000000000ecc';
    let activeRunId = runId;
    const conversation = ['The proxy sends both requests even with a warm cache.', 'The cached branch still needs a regional key.'];
    const prompts = new Map<string, string>();
    const modelId = 'careful-builder-model';
    const steering = 'Keep cold requests out of the currency cache.';
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === '/v1/account/encryption/currentness') {
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, updatedAt: 1 } };
      }
      const [, sessionId, resource] = /^\/v[12]\/sessions\/([^/]+)(?:\/(turns|messages))?$/.exec(pathname) ?? [];
      const turn = turns.find(candidate => candidate.sessionId === sessionId);
      if (!sessionId || !turn) throw new Error(`Unexpected Session read: ${url}`);
      if (resource === 'turns') return { status: 200, data: { v: 1, sessionId, updatedAt: 3, turns: [
        { turnId: sessionId, initiator: 'workflow', status: 'completed', startedAt: 1, updatedAt: 3,
          transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: 3, startUserMessageSeq: 1 } },
      ] } };
      if (resource === 'messages') return { status: 200, data: { messages: [
        { id: 'prompt', seq: 1, createdAt: 1, messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: prompts.get(sessionId) } } } },
        ...(sessionId === turns[0]?.sessionId ? [{ id: 'steering', seq: 2, createdAt: 2, messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: steering } } } }] : []),
        { id: 'reply', seq: 3, createdAt: 3, messageRole: 'agent',
          content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: transcripts.get(sessionId) } } } },
      ], hasMore: false } };
      const birth = sessionBirths.get(sessionId)!;
      return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
        metadata: JSON.stringify({ machineId: workspace.machineId, path: turn.directory,
          sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
            identity: { sessionCreationTag: deriveWorkflowSessionCreationTag(serverId, birth.runId, birth.creationKey) },
            recipe: { agentTarget, organization: { folderId: null, tagIds: [] },
              execution: { machineId: workspace.machineId, directory: { kind: 'path', path: turn.directory } } },
          }),
        }) }) } };
    });
    onTestFinished(() => get.mockRestore());
    const lessons = ['Keep the two currencies separate.', 'Keep the fallback outside the warmed path.', 'Keep the narrow cache.'];
    let interruption = new AbortController();
    let evaluations = 0;
    let sessionNumber = 0;
    const snapshotReadsDuringSettlement: string[] = [];
    const h = harness({
      onWorkflowRunRead: requestId => {
        if (requestId && h.store.list().some(row => row.blockId === 'settle-candidate'
          && row.execution?.kind === 'action' && row.execution.actionRequestId === requestId)) {
          snapshotReadsDuringSettlement.push(requestId);
        }
      },
      projectDirectory: directory,
      originalCommittedRevision: original,
      workspaceScm: git,
      bypassCommandApprovals: true,
      freshSessionId: () => `careful-session-${++sessionNumber}`,
      onFreshSessionStart: () => {},
      // The Session starts with its model; the first input doesn't repeat it.
      onFreshSessionCreated: (sessionId, creationKey, startedModelId) => {
        expect(startedModelId).toBe(modelId);
        sessionBirths.set(sessionId, { runId: activeRunId, creationKey });
      },
      onInvocationCommitted: row => {
        if (row.blockId === 'evaluate' && row.lifecycle === 'completed' && ++evaluations === 2 && restart) interruption.abort();
        if (row.blockId === 'build' && row.lifecycle === 'completed'
          && turns.length === (builderFails || (replayCut && activeRunId === runId) ? 2 : 3)) interruption.abort();
      },
      session: async (id, _input, step) => {
        expect(id).toBe('build');
        expect(step.execution.agentTarget).toEqual(agentTarget);
        const checkout = step.workspace.directory;
        const index = turns.length;
        const basis = runGit(checkout, ['rev-parse', 'HEAD']).trim();
        const content = await readFile(join(checkout, 'version.txt'), 'utf8');
        const revision = builderFails && index === 0 ? basis : await commit(checkout, ['kept', 'rejected', 'third'][index]!);
        const sessionId = `careful-session-${sessionNumber}`;
        turns.push({ sessionId, directory: checkout, basis, content, revision });
        transcripts.set(sessionId, conversation[index] ?? 'The narrow cache works.');
        return builderFails && index === 0 ? { invalidBuilderResult: true }
          : { idea: `Idea ${index}`, change: `Change ${index}`, lesson: lessons[index] };
      },
      sessionContext: createProductionWorkflowSessionContextReader({ credentials, machineId: workspace.machineId, originSessionId: undefined,
        runSessions: { get runId() { return activeRunId; }, serverId,
          readSteps: async (): Promise<readonly WorkflowCoordinatorInvocation[]> => h.store.list() },
      }),
      sessionInputEnqueue: async request => {
        prompts.set(request.sessionId, request.text);
        return { status: 'accepted', localId: `careful-input-${request.sessionId}` };
      },
      machineCommandRun: async (_command, context) => {
        const cwd = context.browserRequestRulesRun?.workspace.directory;
        if (!cwd) throw new Error('No measurement checkout');
        const revision = runGit(cwd, ['rev-parse', 'HEAD']).trim();
        const value = revision === original ? 10 : [6, 8, 4][turns.findIndex(turn => turn.revision === revision)];
        if (value === undefined) throw new Error(`Unexpected measurement of ${revision}`);
        return { exitCode: 0, stdout: '', stderr: '', report: { revision, environment: 'browser', runner: workspace.machineId,
          reading: { kind: 'value', measure: 'p95', subject: 'price', unit: 's',
            period: { from: 0, to: 1 }, value, coverage: 'complete' } } };
      },
    });
    const snapshot = await accepted(builtin('improve-through-experiments'), {
      objective: 'Reduce price page latency', measurement: './latency-suite',
      conditions: [{ kind: 'measure', id: 'speed', name: 'Page latency', measure: 'p95', unit: 's',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }],
      mode: 'keep_trying', boldness: 'careful', maxTries: 3, maxElapsedMs: 3_600_000,
    }, false, false, {
      workspaceTarget: { project: { ...workspace, directory, checkoutRootPath: directory } },
      roleOverrides: [{ roleId: 'builder', engine: { agentTargetKey: engine, modelId } }],
    });
    const start = () => h.runAccepted(snapshot, false, runId, interruption.signal);
    if (restart) {
      await expect(start()).rejects.toThrow('runtime_interrupted');
      expect(turns).toHaveLength(2);
      interruption = new AbortController();
    }
    await expect(restart ? h.runRetained(runId, interruption) : start()).rejects.toThrow('runtime_interrupted');
    if (replayCut) {
      expect(turns).toHaveLength(2);
      const cut = h.store.list().filter(row => row.blockId === replayCut).at(-1)!;
      const root = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      const facts = await Promise.all([...new Set([root, ...h.store.list().map(row => row.recordId)])].map(async id => {
        const { index, progress } = (await h.store.readInvocationBindingRow(id))!;
        const { attempt, blockKind, invocationPath, frame, container, result, reason, reading, wait } = progress;
        return { index, progress: { attempt, blockKind, invocationPath,
          ...(frame === undefined ? {} : { frame }),
          ...(container === undefined ? {} : { container }),
          ...(reason === undefined ? {} : { reason: { code: reason.code } }),
          ...(reading === undefined ? {} : { reading }),
          ...(wait?.waitEndsAt === undefined ? {} : { wait: { waitEndsAt: wait.waitEndsAt, dateOnly: wait.dateOnly } }),
          ...(result === undefined || index.lifecycle !== 'completed' ? {} : { result }),
        } };
      }));
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
      activeRunId = replayRunId;
      interruption = new AbortController();
      const replay = h.runAccepted({ ...snapshot, executionSeed: { kind: 'replay', fromOccurrencePath: cut.path,
        source: { seededFromRunId: runId, sourceAttemptId: cut.recordId, definition: snapshot.authoredDefinition,
          frozenChildren: snapshot.frozenChildren, inputs: snapshot.inputs, facts },
        },
      }, false, replayRunId, interruption.signal);
      const outcome = await replay.catch(error => error);
      const replayedBuilders = h.store.list().filter(row => row.runId === replayRunId && row.blockId === 'build');
      expect(replayedBuilders.map(row => ({ lifecycle: row.lifecycle, reason: row.reason })), outcome instanceof Error ? outcome.message : JSON.stringify(outcome))
        .toEqual([{ lifecycle: 'completed', reason: undefined }]);
      expect(outcome).toMatchObject({ message: 'runtime_interrupted' });
      const next = turns[2]!;
      expect(next.basis).toBe(turns[0]!.revision);
      expect(prompts.get(next.sessionId)).toContain(lessons[0]);
      expect(prompts.get(next.sessionId)).not.toContain(conversation[0]);
      expect(prompts.get(next.sessionId)).not.toContain(steering);
      return;
    }
    const builds = h.store.list().filter(row => row.blockId === 'build');
    if (builderFails) {
      expect(builds.map(row => row.lifecycle)).toEqual(['failed', 'completed']);
      const evaluation = h.store.list().find(row => row.blockId === 'evaluate');
      expect(evaluation).toMatchObject({ lifecycle: 'completed', result: { outcome: 'miss' } });
      expect(evaluation?.result).not.toHaveProperty('builderSessionId');
      expect(turns[1]?.basis).toBe(original);
      expect(prompts.get(turns[1]!.sessionId)).not.toContain(conversation[0]);
      return;
    }
    expect(builds.map(row => row.lifecycle)).toEqual(['completed', 'completed', 'completed']);
    // Only the gain needs a Run snapshot to settle the independent measurement check.
    expect(snapshotReadsDuringSettlement).toHaveLength(1);
    const evaluationsByRound = h.store.list().filter(row => row.blockId === 'evaluate');
    expect(evaluationsByRound.map(row => ({ lifecycle: row.lifecycle, reason: row.reason, result: row.result }))).toMatchObject([
      { lifecycle: 'completed', result: { outcome: 'gain', builderSessionId: turns[0]?.sessionId } },
      { lifecycle: 'completed', result: { outcome: 'miss', builderSessionId: turns[1]?.sessionId } },
    ]);
    expect(turns.map(turn => turn.content)).toEqual(['original', 'kept', 'kept']);
    expect(turns.map(turn => turn.basis)).toEqual([original, turns[0]?.revision, turns[0]?.revision]);
    expect(new Set(turns.map(turn => turn.directory)).size).toBe(3);
    expect(new Set(turns.map(turn => turn.sessionId)).size).toBe(3);
    expect(runGit(turns[1]!.directory, ['rev-parse', 'HEAD']).trim()).toBe(turns[1]!.revision);
    const [first, second, third] = turns.map(turn => prompts.get(turn.sessionId));
    expect(first).not.toContain(conversation[0]);
    expect(second).toContain(conversation[0]);
    expect(second).toContain(steering);
    expect(second).toContain(lessons[0]);
    expect(third).toContain(conversation[1]);
    expect(third).toContain(lessons[1]);
    expect(third).not.toContain(conversation[0]);
    expect(first).toContain(`This worktree starts at ${original}.`);
    expect(second).toContain(`This worktree starts at ${turns[0]!.revision}.`);
    expect(second).not.toContain('earlier changes are absent');
    expect(third).toContain(`This worktree starts at ${turns[0]!.revision}. Your earlier changes are absent from this worktree.`);
  }, 120_000);

  it('carries one consolidated older experiment lesson and the recent lessons in full', async () => {
    const olderSummary = 'Cache keys must distinguish currencies and tax regions.';
    const lessons = [
      'Do not share cached prices across currencies. This also applies to the summary.',
      'Do not share cached prices across regions. Regional tax is part of the price.',
      'The collection page can avoid repeating the same query. Prefetching does not help.',
      'Batching prices reduces round trips. It requires a batch query.',
      'The warm path can use a smaller index. The index covers published prices only.',
    ];
    const builderInputs: string[] = [];
    let sample = 0;
    const h = harness({
      originalCommittedRevision: 'a'.repeat(40),
      bypassCommandApprovals: true,
      workspaceScm: {
        verifyRecordedWorkspace: async () => 'available',
        realizeWorktree: async ({ displayName }) => ({
          directory: '/repo/worktrees/' + displayName, checkoutRootPath: '/repo/worktrees/' + displayName, branchName: displayName,
        }),
      },
      session: async (id, input) => {
        if (id === 'check-candidate') return { answers: [] };
        expect(id).toBe('build');
        const index = builderInputs.push(input.text) - 1;
        return { idea: `Idea ${index}`, change: `Change ${index}`, lesson: lessons[index],
          ...(input.text.includes('Return that sentence in olderLessons') && index >= 2 ? { olderLessons: olderSummary } : {}) };
      },
      machineCommandRun: async () => {
        const index = Math.min(sample++, 5);
        return { exitCode: 0, stdout: '', stderr: '', report: { revision: (index + 10).toString(16).repeat(40),
          environment: 'browser', runner: workspace.machineId, reading: { kind: 'value', measure: 'p95',
            subject: 'price', unit: 's', period: { from: 0, to: 1 }, value: 10 - index, coverage: 'complete' } } };
      },
    });

    const outcome = await h.run(builtin('improve-through-experiments'), {
      objective: 'Reduce price page latency', measurement: './latency-suite',
      conditions: [{ kind: 'measure', id: 'speed', name: 'Page latency', measure: 'p95', unit: 's',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }],
      mode: 'keep_trying', boldness: 'careful', maxTries: 5, maxElapsedMs: 3_600_000,
    });

    expect(outcome).toMatchObject({ state: 'succeeded' });
    expect(builderInputs[3]).toContain(lessons[1]);
    expect(builderInputs[4]).toContain(olderSummary);
    expect(builderInputs[4]).toContain(lessons[2]);
    expect(builderInputs[4]).toContain(lessons[3]);
    expect(builderInputs[4]).not.toContain('Do not share cached prices across currencies');
    expect(builderInputs[4]).not.toContain('Do not share cached prices across regions');
  }, 120_000);

  it('refuses a visitor experiment without permission to publish before making versions', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'visitor-env', serverId: 'home', projectSourceId: 'visitor-source' });
    const h = harness({
      deploymentAction: async (id, input) => {
        if (id === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) {
          expect(input).toMatchObject({ serverId: 'home', environmentId: environment.id });
          return { ok: true, environment, targetLinks: [] };
        }
        throw new Error(`The visitor experiment attempted ${id} without permission`);
      },
      homeDomainAction: async ({ actionId, input }) => {
        expect(actionId).toBe(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1);
        expect(input).toMatchObject({ serverId: 'home', projectSourceId: environment.projectSourceId });
        return { items: [{ environmentId: environment.id, mayChange: false }] };
      },
    });
    const outcome = await h.run(builtin('improve-through-experiments'), {
      objective: 'Increase sign-ups', conditions: [{ kind: 'measure', id: 'signup', name: 'Sign-ups',
        measure: 'signup', unit: 'rate', subject: 'pricing', comparator: 'gt', target: '0.1', precision: 2,
        mustStay: false, proof: 'self' }], mode: 'keep_trying', maxTries: 2, maxElapsedMs: 3_600_000,
      answer: { kind: 'visitors', serverId: 'home', environmentId: environment.id, key: 'pricing' },
      winner: 'person', nextRound: 'ask', shares: [50, 25, 25], roundDays: 1, readingAfterDays: 1, endsAtMs: Date.now() + 3 * 86_400_000,
      comparison: { goal: { id: 'signup', kind: 'rate', direction: 'higher', unit: 'rate',
        windowMs: 86_400_000, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
    });
    expect(outcome).toMatchObject({ state: 'succeeded', finalOutput: { visitors: { startRefusal: 'may_not_publish' } } });
    expect(h.sessionInputs).toHaveLength(0);
  });

  it('explains why the visitor experiment cannot start from a branch missing its live fallback', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'visitor-env', serverId: 'home', projectSourceId: 'visitor-source' });
    const address = { kind: 'visitors', serverId: 'home', environmentId: environment.id, key: 'pricing' } as const;
    const day = 86_400_000;
    const original = 'a'.repeat(40);
    const runId = 'builtin-run';
    const candidate = `${runId}-1-1`;
    const h = harness({
      workSessionId: 'visitor-builder',
      workspaceScm: {
        realizeWorktree: async () => ({ directory: '/fixture/visitor', checkoutRootPath: '/fixture/visitor', branchName: 'new-version' }),
        verifyRecordedWorkspace: async () => 'available',
      },
      originalCommittedRevision: original,
      bypassCommandApprovals: true,
      checks: [{ commit: original, fallback: false, previews: [{ versionId: candidate, available: true }] }],
      session: async id => {
        expect(id).toBe('visitor-build');
        return { branch: 'new-version', base: 'main', title: 'Preview', body: '',
          previewAddresses: [{ versionId: candidate, address: 'https://site.test/preview', name: 'New page' }] };
      },
      deploymentAction: async id => {
        expect(id).toBe(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1);
        return { ok: true, environment, targetLinks: [] };
      },
      homeDomainAction: async ({ actionId }) => {
        expect(actionId).toBe(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1);
        return { items: [{ environmentId: environment.id, environmentName: 'Website', key: address.key, mayChange: true,
          production: true, revision: 12, content: null, changedAtMs: 1, lastAskedOnDay: null,
          serving: { originalVersionId: 'original', allowedOrigins: ['https://site.test'],
            versions: [{ id: 'original', value: { kind: 'branch', name: 'main' } }, { id: 'kept', value: { kind: 'branch', name: 'kept' } }],
            rules: [{ id: 'ordinary', kind: 'everyone', off: false, versionId: 'kept' }], test: null } }] };
      },
    });
    const finished = await h.run(builtin('improve-through-experiments'), {
      objective: 'Increase sign-ups', conditions: [{ kind: 'measure', id: 'signup', name: 'Sign-ups',
        measure: 'signup', unit: 'rate', subject: 'pricing', comparator: 'gt', target: '0.1', precision: 2,
        mustStay: false, proof: 'self' }], mode: 'keep_trying', maxTries: 2, maxElapsedMs: 3_600_000,
      answer: address, winner: 'person', nextRound: 'ask', shares: [50, 50], roundDays: 1, readingAfterDays: 1, endsAtMs: Date.now() + 3 * day,
      comparison: { goal: { id: 'signup', kind: 'rate', direction: 'higher', unit: 'rate',
        windowMs: day, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
    }, false, runId);
    expect(h.store.list().find(row => row.blockId === 'visitor-previews')?.result).toMatchObject({ reason: 'fallback_unverified' });
    expect(h.scmRequests).toEqual([]);
    expect(finished.state).toBe('succeeded');
    expect(h.store.list().find(row => row.blockId === 'visitor-record')?.result).toMatchObject({ startRefusal: 'fallback_unverified' });
    const summary = await h.executeAction(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false },
      { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default' });
    if (!summary.ok) throw new Error(JSON.stringify(summary));
    const { run } = WorkflowRunGetResultV1Schema.parse(summary.result);
    const rows = await Promise.all(h.store.list().map(row => h.store.readInvocationBindingRow(row.recordId)));
    expect(projectExperimentRun(run, rows.flatMap(row => row ? [row] : [])).visitors).toMatchObject({ startRefusal: 'fallback_unverified' });
  });

  it.each([
    { answer: { choice: 'go_back' }, restore: 'confirmed' },
    { answer: { choice: 'go_back' }, restore: 'unconfirmed', stopFailure: 'allocation_changed' },
    { answer: { choice: 'go_back' }, restore: 'unconfirmed', stopFailure: 'unavailable' },
    { answer: { choice: 'keep', versionId: 'challenger' }, restore: undefined },
    { answer: 'not_now', restore: undefined },
    { answer: { choice: 'keep_and_show', versionId: 'challenger' }, restore: undefined, followup: true },
  ] as const)('settles the admitted visitor choice $answer with restore $restore ($stopFailure)', async (scenario) => {
    const { answer, restore } = scenario;
    const followup = 'followup' in scenario;
    const stopFailure = 'stopFailure' in scenario ? scenario.stopFailure : undefined;
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'visitor-env', serverId: 'home', projectSourceId: 'visitor-source' });
    const address = { kind: 'visitors', serverId: 'home', environmentId: environment.id, key: 'pricing' } as const;
    const day = 86_400_000;
    const now = Date.now();
    const endsAtMs = now + 3 * day;
    const versions = [{ id: 'challenger', branch: 'challenger', share: 50 }];
    const shares = [{ versionId: 'original', percent: 50 }, { versionId: 'challenger', percent: 50 }];
    const started = { environmentId: environment.id, key: address.key, testId: 'allocated-test', round: 1, revision: 12, allocationRevision: 10, endsAtMs };
    const second = { ...started, round: 2, revision: 14, allocationRevision: 13 };
    const secondVersions = [{ id: 'new-page', branch: 'new-page', share: 50 }];
    const secondShares = [{ versionId: 'challenger', percent: 50 }, { versionId: 'new-page', percent: 50 }];
    let active: typeof started | undefined;
    let allocation = shares;
    let servingVersion = 'original';
    const counted = (split: typeof started) => {
      const first = split.round === 1;
      return { choice: { kind: 'ask' }, result: {
        testId: split.testId, round: split.round, allocationRevision: split.allocationRevision, readAt: now,
        case: first ? 'one-winner' : 'too-close', keepVersion: first ? 'challenger' : null,
        qualifyingVersions: first ? ['challenger'] : [], gaps: [],
        versions: allocation.map(({ versionId }) => ({ version: versionId, assigned: 100, displayed: 100, couldntShow: 0, unreported: 0 })),
        arrival: [], display: [], limits: [], cohorts: [],
        goals: [{ id: 'signup', unit: 'rate', direction: 'higher', purpose: 'main', versions: allocation.map(({ versionId }, index) =>
          ({ version: versionId, value: (first ? [0.03, 0.7] : [0.0921, 0.6852])[index], n: 100, range: null })), contrasts: [] }],
      } };
    };
    const homeCalls: string[] = [];
    const h = harness({
      bypassCommandApprovals: true,
      deploymentAction: async id => {
        expect(id).toBe(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1);
        return { ok: true, environment, targetLinks: [] };
      },
      homeDomainAction: async ({ actionId, input }) => {
        homeCalls.push(actionId);
        switch (actionId) {
          case DEPLOYMENT_VERSION_START_ACTION_ID_V1:
            if (active) {
              expect(followup).toBe(true);
              expect(input).toMatchObject({ expectedRevision: started.revision + 1, shares: secondShares });
              active = second;
              allocation = secondShares;
            } else {
              active = started;
            }
            return active;
          case DEPLOYMENT_VERSION_LIST_ACTION_ID_V1:
            return { items: [{ environmentId: environment.id, environmentName: 'Website', key: address.key,
              mayChange: true, production: true, revision: active?.revision ?? 9, content: null, changedAtMs: now, lastAskedOnDay: null,
              serving: { originalVersionId: 'original', allowedOrigins: ['https://site.test'],
                versions: [...new Set(['original', ...allocation.map(({ versionId }) => versionId)])]
                  .map(versionId => ({ id: versionId, value: { kind: 'branch', name: versionId } })),
                rules: [{ id: 'ordinary', kind: 'everyone', off: false, versionId: servingVersion }],
                test: active ? { id: active.testId, ruleId: 'ordinary', round: active.round, allocationRevision: active.allocationRevision,
                  state: 'running', startedAtMs: now - 2 * day, newVisitorsUntilMs: now - day, resultOnMs: now - 1, endsAtMs, endedAtMs: null, keptVersionId: null, shares: allocation } : null,
              }, ...(active ? { countedResults: [counted(active)] } : {}) }] };
          case DEPLOYMENT_VERSION_STOP_ACTION_ID_V1:
            expect(input).toEqual({ serverId: 'home', environmentId: environment.id, key: address.key,
              expectedRevision: started.revision, allocationRevision: started.allocationRevision });
            if (stopFailure === 'allocation_changed') return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict',
              details: { reason: 'deployment_version_allocation_changed' } };
            if (stopFailure === 'unavailable') return { ok: false, errorCode: 'deployment_unavailable', error: 'deployment_unavailable' };
            return { ...started, revision: started.revision + 1 };
          case DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1: {
            if (!active) throw new Error('No visitor allocation');
            const versionId = active.round === 1 ? 'challenger' : 'new-page';
            expect(input).toMatchObject({ expectedRevision: active.revision, versionId });
            servingVersion = versionId;
            return { ...active, revision: active.revision + 1 };
          }
          default:
            throw new Error(`Unexpected Home Action ${actionId}`);
        }
      },
    });

    // Exercise the starter's counted reading and decision corridor. Start the already-built
    // versions at the Home boundary so this case does not need a repository or a deploy.
    const starter = builtin('improve-through-experiments');
    const visitor = starter.blocks.find(block => block.id === 'visitor-experiment');
    if (visitor?.kind !== 'group') throw new Error('Missing visitor experiment');
    const round = visitor.body.find(block => block.id === 'visitor-rounds');
    if (round?.kind !== 'loop') throw new Error('Missing visitor rounds');
    const work = round.body[0];
    if (work?.kind !== 'group') throw new Error('Missing visitor round');
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const item = (field: string) => ({ kind: 'item' as const, field: 'value' as const, path: [field] });
    const first = { kind: 'compare' as const, operator: 'eq' as const,
      left: { kind: 'iteration' as const, field: 'index' as const }, right: literal(0) };
    const previousBaseline = { kind: 'result' as const, producer: { blockId: work.id,
      scope: { kind: 'previous_iteration' as const, loopBlockId: round.id } }, path: ['visitor-view', 'bestVersionId'] };
    const baseline = followup ? previousBaseline : literal('original');
    const required = new Set(['visitor-reading', 'visitor-admission-list', 'visitor-plan', 'visitor-question',
      'visitor-answer-next', 'visitor-answer', 'visitor-decision', 'visitor-keep', 'visitor-restore',
      'visitor-permission', 'visitor-switch', ...(followup ? ['visitor-running-list', 'visitor-view'] : [])]);
    const body = work.body.filter(block => required.has(block.id)).map(block => {
      if (block.kind === 'loop' && block.id === 'visitor-reading') return { ...block, body: block.body.map(read =>
        read.kind === 'action' && read.id === 'visitor-read'
          ? { ...read, input: { ...read.input, baselineVersionId: baseline } } : read) };
      if (block.kind !== 'action') return block;
      switch (block.id) {
        case 'visitor-question':
          return { ...block, input: { ...block.input, versions: followup ? item('eligible') : literal(versions), baselineVersionId: baseline,
            nextVersions: followup ? item('next') : literal(versions), nextResultOnMs: literal(now + 2 * day) } };
        case 'visitor-permission':
          return { ...block, input: { ...block.input, checked: literal(true) } };
        case 'visitor-switch':
          return { ...block, onlyWhen: followup ? { kind: 'any' as const, conditions: [first, {
            kind: 'compare' as const, operator: 'eq' as const, right: literal(true),
            left: { kind: 'result' as const, producer: { blockId: 'visitor-permission', scope: { kind: 'current' as const } }, path: ['show'] },
          }] } : first,
            input: { serverId: literal('home'), environmentId: literal(environment.id), key: literal(address.key),
              expectedRevision: followup ? item('revision') : literal(9), shares: followup ? item('shares') : literal(shares),
              newVisitorsUntilMs: literal(now + day), resultOnMs: literal(now + 2 * day), endsAtMs: literal(endsAtMs) } };
        case 'visitor-view': {
          const { baselinePreviews: _baselinePreviews, ...input } = block.input;
          return { ...block, input: { ...input, ideas: literal([]) } };
        }
        default: return block;
      }
    });
    const always = work.always?.map(block => {
      if (block.kind !== 'action' || block.id !== 'visitor-record') return block;
      const { reports: _reports, release: _release, view, previews: _previews, ...input } = block.input;
      return { ...block, input: followup ? { ...input, view } : input };
    });
    const repetition = followup ? { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop', items: literal([
      { shares, revision: 9, eligible: [], next: [] },
      { shares: secondShares, revision: started.revision + 1, eligible: versions, next: secondVersions },
      { shares: [], revision: 0, eligible: secondVersions, next: [] },
    ]) } : round.repetition;
    const definition = WorkflowDefinitionV1Schema.parse({ ...starter,
      blocks: [{ ...visitor, body: visitor.body.map(block => block === round ? { ...round, repetition, body: [{ ...work, body, always }] } : block) }],
      finalOutput: { kind: 'result', producer: { blockId: visitor.id, scope: { kind: 'current' } }, path: ['visitor-finish'] },
    });
    const runId = 'builtin-run';
    const input = {
      objective: 'Increase sign-ups', conditions: [{ kind: 'measure', id: 'signup', name: 'Sign-ups',
        measure: 'signup', unit: 'rate', subject: 'pricing', comparator: 'gt', target: '0.1', precision: 2,
        mustStay: false, proof: 'self' }], mode: 'keep_trying', maxTries: 2, maxElapsedMs: 3_600_000,
      answer: address, winner: answer === 'not_now' ? 'results' : 'person', nextRound: 'ask', maxRounds: 2,
      shares: [50, 50], roundDays: 1, readingAfterDays: 1, endsAtMs,
      comparison: { goal: { id: 'signup', kind: 'rate', direction: 'higher', unit: 'rate',
        windowMs: day, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
    };
    const waiting = await h.run(definition, input, false, runId);
    const describeRows = () => h.store.list().map(({ blockId, lifecycle, reason, validationIssues }) => ({ blockId, lifecycle, reason, validationIssues }));
    expect(waiting, JSON.stringify({ waiting, rows: describeRows() })).toMatchObject({ state: 'waiting_for_review' });
    expect(h.store.list().find(row => row.blockId === 'visitor-read' && row.lifecycle === 'completed')?.result)
      .toMatchObject({ state: 'settled', split: { allocationRevision: started.allocationRevision } });
    expect(homeCalls).not.toContain(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1);
    expect(homeCalls).not.toContain(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1);
    const hold = h.store.list().find(row => row.lifecycle === 'waiting_for_review');
    if (!hold) throw new Error('Expected the issued visitor choice');
    expect(hold.blockId).toBe(answer === 'not_now' ? 'visitor-answer-next' : 'visitor-answer');
    await h.store.commitFact({ key: hold.key, lifecycle: 'completed', result: answer,
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });

    if (followup) {
      expect(await h.runRetained(runId), JSON.stringify(describeRows())).toMatchObject({ state: 'waiting_for_review' });
      const secondHold = h.store.list().find(row => row.blockId === 'visitor-answer' && row.lifecycle === 'waiting_for_review');
      if (!secondHold) throw new Error('Expected the second round choice');
      const project = async () => {
        const response = await h.executeAction(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false },
          { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default' });
        if (!response.ok) throw new Error(JSON.stringify(response));
        const { run } = WorkflowRunGetResultV1Schema.parse(response.result);
        const rows = await Promise.all(h.store.list().map(row => h.store.readInvocationBindingRow(row.recordId)));
        return projectExperimentRun(run, rows.flatMap(row => row ? [row] : []));
      };
      await h.store.commitFact({ key: secondHold.key, lifecycle: 'completed', result: { choice: 'keep', versionId: 'new-page' },
        review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
      const applying = (await project()).visitors;
      expect(applying).not.toHaveProperty('keep');
      expect(applying?.rounds[1]).toMatchObject({ bestVersionId: 'challenger',
        results: [{ versionId: 'new-page', value: 0.6852, baseValue: 0.0921 }] });
      expect((await project()).visitors?.rounds[0]?.results?.[0]?.value).toBe(0.7);
      expect(await h.runRetained(runId), JSON.stringify(describeRows())).toMatchObject({ state: 'succeeded' });
      expect((await project()).visitors?.keep).toMatchObject({ versionId: 'new-page', state: 'confirmed' });
      expect(servingVersion).toBe('new-page');
      return;
    }
    const finished = await h.runRetained(runId);
    expect(finished, JSON.stringify({ finished, rows: describeRows() })).toMatchObject({ state: 'succeeded' });
    if (stopFailure) {
      const stop = h.store.list().filter(row => row.blockId === 'visitor-restore').at(-1);
      expect(stop).toMatchObject({
        lifecycle: 'failed', reason: stopFailure === 'allocation_changed' ? 'deployment_conflict' : 'deployment_unavailable',
      });
    }
    const lastRecord = h.store.list().filter(row => row.blockId === 'visitor-record').at(-1)?.result;
    if (restore) {
      expect(lastRecord).toMatchObject({ restore: { state: restore } });
      expect(finished.finalOutput).toMatchObject({ restore: { state: restore } });
      if (stopFailure) {
        const summary = await h.executeAction(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false },
          { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default' });
        if (!summary.ok) throw new Error(JSON.stringify(summary));
        const { run } = WorkflowRunGetResultV1Schema.parse(summary.result);
        const rows = await Promise.all(h.store.list().filter(row => row.runId === runId)
          .map(row => h.store.readInvocationBindingRow(row.recordId)));
        expect(projectExperimentRun(run, rows.flatMap(row => row ? [row] : [])).visitors?.restore)
          .toMatchObject({ state: stopFailure === 'allocation_changed' ? 'superseded' : 'unconfirmed',
            code: stopFailure === 'allocation_changed' ? 'deployment_version_allocation_changed' : 'deployment_unavailable' });
      }
    } else {
      expect(lastRecord).not.toHaveProperty('restore');
    }
    await h.runRetained(runId);
    expect(homeCalls.filter(id => id === DEPLOYMENT_VERSION_STOP_ACTION_ID_V1)).toHaveLength(restore ? 1 : 0);
    expect(homeCalls.filter(id => id === DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1)).toHaveLength(typeof answer === 'object' && answer.choice === 'keep' ? 1 : 0);
    expect(h.scmRequests).toEqual([]);
  });

  it('forks the next visitor round from the checked live commit after reopening the Run', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'visitor-round-checkout-'));
    onTestFinished(() => rm(directory, { force: true, recursive: true }));
    const repo = join(directory, 'repo');
    await mkdir(repo);
    runGit(repo, ['init', '-b', 'main']);
    runGit(repo, ['config', 'user.name', 'Visitor fixture']);
    runGit(repo, ['config', 'user.email', 'visitor@example.test']);
    await writeFile(join(repo, 'A'), 'original');
    runGit(repo, ['add', 'A']);
    runGit(repo, ['commit', '-m', 'Initial site']);
    const original = runGit(repo, ['rev-parse', 'HEAD']).trim();

    const environment = createDeploymentEnvironmentHeaderV1({ id: 'visitor-env', serverId: 'home', projectSourceId: 'source' });
    const address = { kind: 'visitors', serverId: 'home', environmentId: environment.id, key: 'pricing' } as const;
    const day = 86_400_000;
    const now = Date.now();
    const endsAtMs = now + 5 * day;
    const started: { revision: number; allocationRevision: number; round: number; testId: string; environmentId: string; key: string }[] = [];
    let checked = '';
    let checkout = '';
    let kept = 'A';
    let deployed = original;
    const servingVersion = (id: string) => {
      const files = runGit(repo, ['ls-tree', '--name-only', deployed]).trim().split('\n');
      return files.includes(id) ? id : 'A';
    };
    const h = harness({
      workSessionId: 'visitor-builder',
      projectDirectory: repo,
      originalCommittedRevision: original,
      bypassCommandApprovals: true,
      workspaceScm: {
        realizeWorktree: async ({ baseRef, displayName }) => {
          checkout = join(directory, displayName);
          runGit(repo, ['worktree', 'add', '-b', displayName, checkout, baseRef]);
          return { directory: checkout, checkoutRootPath: checkout, branchName: displayName };
        },
        verifyRecordedWorkspace: async (workspace) => {
          runGit(workspace.checkoutRootPath, ['rev-parse', '--verify', 'HEAD']);
          return 'available';
        },
      },
      session: async id => {
        if (id === 'visitor-check') {
          checked = runGit(checkout, ['rev-parse', 'HEAD']).trim();
          return { commit: checked, fallback: true, previews: [] };
        }
        expect(id).toBe('visitor-build');
        const additions = started.length === 0 ? ['B'] : ['C', 'D'];
        for (const name of additions) await writeFile(join(checkout, name), name);
        runGit(checkout, ['add', ...additions]);
        runGit(checkout, ['commit', '-m', 'New versions']);
        return { branch: runGit(checkout, ['branch', '--show-current']).trim(), base: 'main',
          title: 'Visitor previews', body: '', previewAddresses: additions.map(versionId => ({ versionId, address: 'https://site.test/' + versionId, name: versionId })) };
      },
      deploymentAction: async id => {
        expect(id).toBe(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1);
        return { ok: true, environment, targetLinks: [] };
      },
      homeDomainAction: async ({ actionId, input }) => {
        switch (actionId) {
          case DEPLOYMENT_VERSION_START_ACTION_ID_V1: {
            deployed = checked;
            const round = started.length + 1;
            const split = { environmentId: address.environmentId, key: address.key, testId: 'allocation',
              round, revision: 10 * round, allocationRevision: 10 * round };
            started.push(split);
            return split;
          }
          case DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1:
            expect(input).toMatchObject({ versionId: 'B', expectedRevision: 10 });
            kept = 'B';
            return { ...started[0]!, revision: 11 };
          case DEPLOYMENT_VERSION_STOP_ACTION_ID_V1:
            expect(input).toMatchObject({ expectedRevision: 20, allocationRevision: 20 });
            return { ...started[1]!, revision: 21 };
          default:
            throw new Error(`Unexpected Home Action ${actionId}`);
        }
      },
    });

    // The deploy provider and Home are outside this run. Keep the starter's real builder,
    // check result and switch receipts, with test answers in place of waiting for visitors.
    const starter = builtin('improve-through-experiments');
    const visitor = starter.blocks.find(block => block.id === 'visitor-experiment');
    if (visitor?.kind !== 'group') throw new Error('Missing visitor experiment');
    const round = visitor.body.find(block => block.id === 'visitor-rounds');
    if (round?.kind !== 'loop') throw new Error('Missing visitor rounds');
    const work = round.body[0];
    if (work?.kind !== 'group') throw new Error('Missing visitor round');
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const iteration = { kind: 'iteration', field: 'index' } as const;
    const isRound = (index: number) => ({ kind: 'compare' as const, operator: 'eq' as const, left: iteration, right: literal(index) });
    const exists = (blockId: string, ...path: string[]) => ({ kind: 'exists' as const,
      value: { kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path } });
    const body = work.body.flatMap((block): typeof work.body => {
      switch (block.id) {
        case 'visitor-build':
          if (block.kind !== 'step') throw new Error('Missing visitor builder');
          return [{ ...block, onlyWhen: { kind: 'not', condition: isRound(2) }, input: [literal(address)] }];
        case 'visitor-check':
          if (block.kind !== 'step') throw new Error('Missing visitor checker');
          // The test answers as a Session, which the starter's background Role can't be.
          return [{ ...block, input: [literal(address)], execution: { ...block.execution, roleId: 'builder', executionTarget: { kind: 'session' } } }];
        case 'visitor-switch':
          if (block.kind !== 'action') throw new Error('Missing visitor switch');
          return [{ ...block, onlyWhen: exists('visitor-check', 'commit'), input: {
            serverId: literal(address.serverId), environmentId: literal(address.environmentId), key: literal(address.key),
            expectedRevision: literal(9), ruleId: literal('ordinary'), newVisitorsUntilMs: literal(now + day),
            resultOnMs: literal(now + 2 * day), endsAtMs: literal(endsAtMs),
            shares: literal([{ versionId: 'A', percent: 50 }, { versionId: 'B', percent: 50 }]),
          } }, {
            kind: 'wait', id: 'visitor-fixture-continue', name: 'Wait to continue the test', onlyWhen: isRound(0),
            document: { text: 'Continue the visitor experiment.', references: [], attachments: [] },
            choices: [{ id: 'continue', label: 'Continue' }],
          }];
        case 'visitor-keep':
          if (block.kind !== 'action') throw new Error('Missing visitor keep');
          return [{ ...block, onlyWhen: isRound(1), input: { serverId: literal(address.serverId),
            environmentId: literal(address.environmentId), key: literal(address.key), expectedRevision: literal(10), versionId: literal('B') } }];
        case 'visitor-restore':
          if (block.kind !== 'action') throw new Error('Missing visitor restore');
          return [{ ...block, onlyWhen: isRound(2), input: { serverId: literal(address.serverId),
            environmentId: literal(address.environmentId), key: literal(address.key), expectedRevision: literal(20), allocationRevision: literal(20) } }];
        default:
          return [];
      }
    });
    // Recording the round and its result at the Home are outside this run.
    const { always: _finish, ...experiment } = visitor;
    const { always: _record, ...roundWork } = work;
    const definition = WorkflowDefinitionV1Schema.parse({ ...starter,
      blocks: [{ ...experiment,
        body: visitor.body.map(block => block === round ? { ...round, body: [{ ...roundWork, body }] } : block) }],
      finalOutput: { kind: 'result', producer: { blockId: visitor.id, scope: { kind: 'current' } }, path: ['visitor-rounds'] },
    });
    const input = {
      objective: 'Increase sign-ups', conditions: [{ kind: 'measure', id: 'signup', name: 'Sign-ups',
        measure: 'signup', unit: 'rate', subject: 'pricing', comparator: 'gt', target: '0.1', precision: 2,
        mustStay: false, proof: 'self' }], mode: 'keep_trying', maxTries: 2, maxElapsedMs: 3_600_000,
      answer: address, winner: 'person', nextRound: 'ask', maxRounds: 2,
      shares: [50, 25, 25], roundDays: 1, readingAfterDays: 1, endsAtMs,
      comparison: { goal: { id: 'signup', kind: 'rate', direction: 'higher', unit: 'rate',
        windowMs: day, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
    };
    const runId = 'builtin-run';
    const describeRows = () => h.store.list().map(({ blockId, lifecycle, reason, validationIssues }) => ({ blockId, lifecycle, reason, validationIssues }));
    const waiting = await h.run(definition, input, false, runId);
    expect(waiting, JSON.stringify(describeRows())).toMatchObject({ state: 'waiting_for_review' });
    const hold = h.store.list().find(row => row.blockId === 'visitor-fixture-continue' && row.lifecycle === 'waiting_for_review');
    if (!hold) throw new Error('Expected the continue wait');
    expect(servingVersion('B')).toBe('B');
    await writeFile(join(checkout, 'unchecked'), 'not deployed');
    runGit(checkout, ['add', 'unchecked']);
    runGit(checkout, ['commit', '-m', 'An unchecked edit after going live']);
    await h.store.commitFact({ key: hold.key, lifecycle: 'completed', result: 'continue',
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });

    // A fresh coordinator still has the preceding checkout's commit in the same repository.
    const finished = await h.runRetained(runId);
    expect(finished, JSON.stringify(describeRows())).toMatchObject({ state: 'succeeded' });
    expect(h.store.list().find(row => row.blockId === 'visitor-restore' && row.lifecycle === 'completed')).toBeDefined();
    expect(started).toHaveLength(2);
    expect(runGit(repo, ['ls-tree', '--name-only', deployed]).trim().split('\n')).toEqual(['A', 'B', 'C', 'D']);
    expect(servingVersion(kept)).toBe('B');
  });

  it.each(['chosen', 'fixed', 'missing agents'])('starts a catalog experiment without a Session (%s)', async (scenario) => {
    const selected = scenario !== 'missing agents';
    const fixed = scenario === 'fixed';
    const accountId = 'experiment-starter';
    const h = harness({ accountId, noDefaultAgent: true, readWorkflowManagedDefaults: async () => ({
      memberDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 9 } } },
      projectDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } },
      ...(fixed ? { teamName: 'Engineering', teamDefaults: {
        team: { fixedSettings: { coordinationHelperQuietReport: { afterMinutes: 15 } } }, groups: {},
      } } : {}),
    }) });
    const quiet = { value: { afterMinutes: fixed ? 15 : 2 }, source: fixed ? 'team' : 'request' };
    const runId = '00000000-0000-4000-8000-000000000ec0';
    const requestId = 'experiment-start';
    const target = { kind: 'machine', machineId: workspace.machineId,
      project: { machineId: workspace.machineId, directory: workspace.directory } } as const;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
      binding: { serverIdentityId: 'home', accountId, custodianAccountId: accountId,
        authentication: { kind: 'account', tokenEpoch: 0 }, machineId: target.machineId, installationId: 'installation',
        requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
        target, admittedMachineRole: 'manage', actionId: WORKFLOW_RUN_START_ACTION_ID_V1 } });
    const start = await h.executeAction(WORKFLOW_RUN_START_ACTION_ID_V1, {
      runId, source: { kind: 'catalog', workflow: 'builtin:improve-through-experiments' },
      inputs: { objective: 'Reduce price page latency', conditions: [{ kind: 'measure', id: 'speed', name: 'Price page latency',
        measure: 'p95', unit: 's', subject: 'price', comparator: 'lt', target: '2', precision: 2,
        mustStay: false, proof: 'self' }], measurement: 'npm run bench -- --json',
        mode: 'keep_trying', boldness: 'careful', maxTries: 2, maxElapsedMs: 3_600_000 },
      ...(selected ? { settings: { coordinationHelperQuietReport: { afterMinutes: 2 } }, roleOverrides: [
        { roleId: 'builder', engine: { agentTargetKey: otherEngine } },
        { roleId: 'second_opinion', engine: { agentTargetKey: engine } },
      ] } : {}),
    }, { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', actionCaller: { kind: 'host' },
      runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home', actionRequestId: requestId,
      externalActionTarget: target, externalActionContinuation: true,
      externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
        accountId, serverId: 'home', accountEncryptionMode: 'plain',
        projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null,
          randomBytes: () => { throw new Error('Plain Account needs no keys'); } }),
        isCurrent: async () => true, readArtifact: async () => null,
      } },
    });
    if (!selected) {
      expect(start, JSON.stringify(start)).toMatchObject({ ok: false, effectAttempted: false,
        errorCode: 'target_unavailable', details: { reason: 'engine_unavailable' } });
      expect(() => h.openRetainedSnapshot(runId)).toThrow('Missing admitted Workflow');
      return;
    }
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    const snapshot = h.openRetainedSnapshot(runId);
    expect(snapshot.origin).toMatchObject({ kind: 'direct' });
    expect(snapshot.origin).not.toHaveProperty('originSessionId');
    expect(supportsWorkflowAnotherRoundV1(snapshot.authoredDefinition)).toBe(true);
    expect(snapshot.materializedLeaves.find(leaf => leaf.blockId === 'build')).toMatchObject({
      role: { roleId: 'builder' }, selection: { agentTarget: otherAgentTarget,
        helperQuietReport: quiet },
    });
    for (const blockId of Object.values(workflowExperimentCheckBlocks)) {
      expect(snapshot.materializedLeaves.find(leaf => leaf.blockId === blockId)).toMatchObject({
        role: { roleId: 'second_opinion' }, executionTarget: { kind: 'detached_run' },
        selection: { agentTarget, conversation: { kind: 'fresh' }, permissionMode: 'read-only',
          helperQuietReport: quiet },
      });
    }
  });

  it.each(['keep-going', 'review-and-converge'])('refuses %s without an origin before native effects', async (id) => {
    const h = harness();
    await expect(h.run(builtin(id), { reviewers: [{ kind: 'engine', engineId: engine }] }, false)).rejects.toThrow('invalid_input');
    expect(h.launches).toEqual([]); expect(h.goals).toEqual([]);
  });
  // REVIEWS-1117 plan 03 U2: new authored starts are one pass. Accepted
  // historical definitions retain their original loop, rather than supplying
  // that loop as the current starter's execution policy.
  it('admits each intentional Review engine once and dispatches its frozen Role after the catalog changes', async () => {
    const h = harness({ workDepthLimit: 1, reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewInput = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review once.', reviewers: [
      { kind: 'engine', engineId: engine, roleId: 'custom-reviewer', connectedServices: null },
      { kind: 'engine', engineId: engine, roleId: 'custom-reviewer', connectedServices: null },
    ] });
    let source = RoleArtifactV1Schema.parse({ name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review as selected.'), enabled: true,
      workspaceWrites: 'allow', secondOpinion: 'off',
      engine: { agentTargetKey: otherEngine, modelId: 'admitted-model' }, runsAs: { kind: 'background_run', intent: 'review' } });
    const roleReads: string[] = [];
    const admitted: string[] = [];
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const snapshot = await accepted(composed.definition, composed.inputs, true, false, {
      admission: { kind: 'agent', admitLeaf: async (leaf, facts) => {
        admitted.push(leaf.blockId);
        return admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, readWorkflowRunLeafStartRequestV1(leaf), {
          caller: { kind: 'originless', runId: 'author', runDepth: 0 }, baseline: { machineId: workspace.machineId, directory: workspace.directory },
          ledSubtreeSessionIds: [], roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
          callerPermissionCeiling: 'read-only', workDepthLimit: 1,
        });
      } },
      effects: { readRoleSelection: async roleId => {
        if (roleId === undefined) return {};
        roleReads.push(roleId);
        return { settingsRoles: { [roleId]: source } };
      } },
    });
    expect(admitted).toEqual(['step-1-reviewer-1', 'step-1-reviewer-2']);
    expect(roleReads).toEqual(['custom-reviewer']);
    expect(snapshot.materializedLeaves.filter(leaf => leaf.role).map(leaf => ({
      roleId: leaf.role?.roleId, target: leaf.selection.agentTarget, model: leaf.selection.modelSelection?.ref.modelId,
    }))).toEqual(Array.from({ length: 2 }, () => ({ roleId: 'custom-reviewer',
      target: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, model: 'admitted-model' })));
    source = RoleArtifactV1Schema.parse({ ...source, enabled: false,
      engine: { agentTargetKey: engine, modelId: 'changed-model' } });
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'succeeded' });
    expect(roleReads).toEqual(['custom-reviewer']);
    expect(h.store.list().filter(row => row.lifecycle === 'failed').map(row => ({ blockId: row.blockId, reason: row.reason }))).toEqual([]);
    expect(h.launches.map(({ request }) => ({ intent: request.intent, modelId: request.modelId,
      backendTarget: request.backendTarget, connectedServices: request.connectedServices }))).toEqual([
      { intent: 'review', modelId: 'admitted-model', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, connectedServices: null },
      { intent: 'review', modelId: 'admitted-model', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, connectedServices: null },
    ]);
    expect(admitted).toHaveLength(2);
  });

  it('dispatches each loop Run with its frozen Role', async () => {
    const h = harness();
    const names = ['builder', 'reviewer'];
    const reference = { kind: 'happier.workflowInput' as const, ref: 'workflowInput:0', label: 'Item' };
    const token = formatInlineReferenceTokenV1(reference);
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
      roles: names.map(name => ({ roleId: `team_${name}`, name, instructions: roleInstructionsFromTextV1(`Instructions for ${name}`),
        engine: { agentTargetKey: engine }, runsAs: { kind: 'background_run', intent: 'delegate' } })),
      blocks: [{ kind: 'loop', id: 'loop',
        repetition: { kind: 'items', items: literal(names), execution: 'sequential', failurePolicy: 'fail_stop' },
        body: [{ kind: 'action', id: 'start', actionId: 'execution.run.start', input: {
          sessionId: literal(null), intent: literal('delegate'), instructions: literal('Work.'),
          backendTarget: literal(agentTarget), permissionMode: literal('read_only'), retentionPolicy: literal('resumable'),
          runClass: literal('bounded'), ioMode: literal('request_response'),
          roleId: { kind: 'text', input: [{ kind: 'item', field: 'value' }],
            document: { text: `team_${token}`, references: [{ ...reference, token }] } },
        } }],
      }],
    });
    const snapshot = await accepted(definition);
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'succeeded' });
    expect(h.launches.map(({ request, options }) => {
      const roleId = String(request.roleId);
      return { roleId, instructions: options?.agentStartContext?.roles[roleId]?.instructions };
    })).toEqual(names.map(name => ({ roleId: `team_${name}`, instructions: roleInstructionsFromTextV1(`Instructions for ${name}`) })));
  });

  it('starts the approved Agent with its Run Role and limits after the observer publishes Running', async () => {
    const artifactId = 'agent-start-approval';
    const runId = '00000000-0000-4000-8000-000000000a32';
    const actionId = 'execution.run.start';
    const observer = Promise.withResolvers<Parameters<NonNullable<WorkflowActionExecutor['observeApproval']>>[0]>();
    const settlement = Promise.withResolvers<ActionExecuteResult>();
    let approval: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
    const readApproval = () => approval;
    const h = harness({
      workDepthLimit: 2,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        [actionId]: { approvalRequiredSurfaces: ['agent'] },
      } }),
      approvalsCreate: async ({ request }) => { approval = request; return { artifactId }; },
      approvalsGet: async () => readApproval(),
      approvalsUpdate: async ({ request }) => {
        approval = request;
        if (request.status === 'approved' || request.status === 'executing') {
          const { onApproved } = await observer.promise;
          await onApproved?.();
        }
        return { ok: true };
      },
      observeApproval: async input => {
        observer.resolve(input);
        return settlement.promise;
      },
    });
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const instructions = roleInstructionsFromTextV1('Work within the approved Run.');
    const callerLimits = { workspaceWrites: 'deny' as const, onlyTools: ['Read'] };
    const snapshot = await accepted({
      version: 1, defaults: {}, inputs: [],
      roles: [{ roleId: 'runner', name: 'Runner', instructions, engine: { agentTargetKey: engine },
        runsAs: { kind: 'background_run', intent: 'delegate' } }],
      blocks: [{ kind: 'action', id: 'start', actionId, input: {
        sessionId: literal(null), intent: literal('delegate'), instructions: literal('Work.'), roleId: literal('runner'),
        backendTarget: literal(agentTarget), permissionMode: literal('read_only'), retentionPolicy: literal('resumable'),
        runClass: literal('bounded'), ioMode: literal('request_response'),
      } }],
    }, {}, false, false, {
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only', callerLimits },
      authenticatedStarterV1: { requestRef: 'start-agent-workflow', requester: { serverId: 'home', accountId: 'account' } },
    });
    const pending = h.runAccepted(snapshot, false, runId);
    try {
      await vi.waitFor(() => {
        const row = h.store.list().find(row => row.blockId === 'start');
        expect(row, JSON.stringify(row)).toMatchObject({ lifecycle: 'waiting_for_approval', execution: { output: { artifactId } } });
      });
      expect(h.launches).toEqual([]);

      const decision = await h.executeAction('approval.request.decide', { artifactId, decision: 'approve' },
        { surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
          runtimeActionMachineId: workspace.machineId });
      expect(h.store.list().find(row => row.blockId === 'start')).toMatchObject({
        lifecycle: 'running', execution: { output: { artifactId } },
      });
      expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
      expect(h.launches).toMatchObject([{
        request: { roleId: 'runner' },
        options: { agentStartContext: { caller: { runId, runDepth: snapshot.workDepth }, callerPermissionCeiling: 'read-only',
          callerLimits, roles: { runner: { instructions } }, workDepthLimit: 2 } },
      }]);
      const executed = readApproval();
      const effect = executed && buildActionExecuteResultFromRecordedApprovalExecution(executed);
      if (!effect) throw new Error('Expected the settled Action execution');
      settlement.resolve(effect);
      expect(await pending).toMatchObject({ state: 'succeeded' });
    } finally {
      settlement.resolve({ ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' });
      await pending;
    }
  });

  // An Action can name its Role inside its own input rather than on the step. Admission freezes that
  // definition too, so the start carries what the person accepted after the catalog changes.
  it.each([
    { startedBy: 'user', actionId: 'review.start' },
    { startedBy: 'agent', actionId: 'review.start' },
    { startedBy: 'trigger', actionId: 'review.start' },
    { startedBy: 'user', actionId: 'execution.run.start' },
    { startedBy: 'user', actionId: 'subagents.delegate.start' },
  ] as const)('dispatches the frozen Role an Action names in its input ($actionId, started by $startedBy)', async ({ startedBy, actionId }) => {
    const h = harness({ workDepthLimit: 1, reviewCounts: { total: 0, needsDecision: 0 } });
    let source = RoleArtifactV1Schema.parse({ name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review as selected.'), enabled: true,
      workspaceWrites: 'deny', secondOpinion: 'off', engine: { agentTargetKey: otherEngine, modelId: 'role-model' },
      runsAs: { kind: 'background_run', intent: actionId === 'review.start' ? 'review' : 'delegate' } });
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const target = { kind: 'detached' };
    const definition: WorkflowDefinitionV1 = { version: 1, defaults: {},
      inputs: actionId === 'review.start' ? [{ name: 'reviewers', valueType: 'json', required: true }] : [],
      blocks: [{ kind: 'action', id: 'named-role', actionId, input: actionId === 'review.start'
        ? { target: literal(target), scope: literal('repository'), instructions: literal('Review once.'), reviewers: { kind: 'input', name: 'reviewers' } }
        : actionId === 'execution.run.start'
          ? { sessionId: literal(null), intent: literal('delegate'), instructions: literal('Work.'), roleId: literal('custom-reviewer'),
            backendTarget: literal({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }),
            permissionMode: literal('read_only'), retentionPolicy: literal('resumable'), runClass: literal('bounded'), ioMode: literal('request_response') }
          : { target: literal(target), instructions: literal('Work.'), backendTargetKeys: literal([engine]), roleId: literal('custom-reviewer') } }] };
    const roleReads: string[] = [];
    const acceptance = accepted(definition, actionId === 'review.start'
      ? { reviewers: [{ kind: 'engine', engineId: engine, roleId: 'custom-reviewer', connectedServices: null }] } : {}, true, false, {
      ...(startedBy !== 'user' ? { admission: { ...(startedBy === 'trigger' ? { kind: 'trigger' as const, workDepth: 1 } : { kind: 'agent' as const }),
        admitLeaf: async (leaf, facts) =>
        admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, readWorkflowRunLeafStartRequestV1(leaf), {
          caller: { kind: 'originless', runId: 'author', runDepth: 0 }, baseline: { machineId: workspace.machineId, directory: workspace.directory },
          ledSubtreeSessionIds: [], roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
          callerPermissionCeiling: 'default', workDepthLimit: 1,
        }) } } : {}),
      effects: { readRoleSelection: async roleId => {
        if (roleId === undefined) return {};
        roleReads.push(roleId);
        return { settingsRoles: { [roleId]: source } };
      } },
    });
    await expect(acceptance).resolves.toBeDefined();
    const snapshot = await acceptance;
    source = RoleArtifactV1Schema.parse({ ...source, enabled: false });
    const outcome = await h.runAccepted(snapshot);
    const evidence = JSON.stringify({ outcome, failed: h.store.list().filter(row => row.lifecycle === 'failed').map(row => row.reason) });
    expect(h.launches, evidence).toHaveLength(1);
    expect(h.launches[0]?.options?.agentStartContext?.roles['custom-reviewer'], evidence).toMatchObject({
      roleId: 'custom-reviewer', enabled: true, instructions: roleInstructionsFromTextV1('Review as selected.'), workspaceWrites: 'deny' });
    // The Role's own engine never replaces the one the Action names.
    expect(h.launches[0]?.request, evidence).toMatchObject({ roleId: 'custom-reviewer' });
    expect(JSON.stringify(h.launches[0]?.request.backendTarget), evidence).toContain('codex');
    expect(roleReads).toEqual(['custom-reviewer']);
  });

  it.each([
    // A Role the requester cannot see is absent from a complete listing, exactly like a deleted one.
    { listing: 'ready', code: 'role_target_unavailable' },
    { listing: 'partial', code: 'role_source_incomplete' },
  ] as const)('refuses a reviewer Role missing from a $listing listing at acceptance and names it', async ({ listing, code }) => {
    await expect(accepted({ version: 1, defaults: {}, inputs: [], blocks: [{ kind: 'action', id: 'named-role', actionId: 'review.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } }, scope: { kind: 'literal', value: 'repository' },
      instructions: { kind: 'literal', value: 'Review once.' },
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: engine, roleId: 'hidden-reviewer', connectedServices: null }] } } }] }, {}, true, false, {
      effects: { readRoleSelection: async () => ({ roleSourceInventory: { status: listing, entries: [] } }) },
    })).rejects.toThrow(JSON.stringify({ code, roleId: 'hidden-reviewer', blockId: 'named-role' }));
  });

  it('refuses a forbidden Review engine at acceptance before native effects', async () => {
    const h = harness();
    const reviewInput = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review once.',
      reviewers: [{ kind: 'engine', engineId: engine }] });
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, await h.admitReview(reviewInput));
    await expect(accepted(composed.definition, composed.inputs, true, false, {
      admission: { kind: 'agent', admitLeaf: async leaf => admitAgentStartV1({ ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        allowBackendTargetOverride: false }, readWorkflowRunLeafStartRequestV1(leaf), {
        caller: { kind: 'originless', runId: 'author', runDepth: 0 }, baseline: { machineId: workspace.machineId, directory: workspace.directory },
        ledSubtreeSessionIds: [], roles: {}, callerPermissionCeiling: 'read-only', workDepthLimit: 1,
      }) },
    })).rejects.toThrow('policy_denied_field');
    expect(h.launches).toEqual([]);
  });

  it.each(['owner', 'guest'] as const)('admits an authored outside Workflow repeat of the exact Review it created (%s)', async (requester) => {
    const parentRunId = '00000000-0000-4000-8000-000000000a12';
    const reviewers = [engine, otherEngine].map(engineId => ({ kind: 'engine', engineId }));
    const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
      'review.start': ['agent'], 'review.new_round': ['agent'], 'workflow.run.start': ['agent'],
    } });
    let reviewRound: ReturnType<typeof ReviewRoundBindingV1Schema.parse> | undefined;
    let originalRunId: string | undefined;
    const unexpectedApprovals: string[] = [];
    const h: ReturnType<typeof harness> = harness({ actionsSettings: settings, reviewCounts: { total: 0, needsDecision: 0 },
      ...(requester === 'guest' ? { machineAdmission: {
        actorAccountId: 'account', custodianAccountId: 'machine-owner', machineId: workspace.machineId,
        installationId: '00000000-0000-4000-8000-000000000a13', role: 'manage', encryptionMode: 'plain',
      } } : {}),
      approvalsCreate: async ({ request }) => {
        unexpectedApprovals.push(request.actionId);
        throw new Error('Unexpected approval in the authored Review journey');
      },
      session: async () => {
        // The native Session returns an exact Run link from the Review the coordinator just finished.
        const launches = h.launches.filter(({ request }) => request.intent === 'review');
        expect(launches).toHaveLength(2);
        const binding = ReviewRoundBindingV1Schema.parse(
          (launches[0]?.request.intentInput as { reviewRound?: unknown }).reviewRound);
        expect(launches[1]?.request.intentInput).toMatchObject({ reviewRound: binding });
        reviewRound = binding;
        expect(h.readReviewMetadata(binding.reviewId)).toMatchObject({ workflowRunId: parentRunId });
        const record = await h.readReview(binding.reviewId);
        const round = record?.rounds.find(candidate => candidate.ordinal === binding.roundOrdinal);
        const roundRun = round?.runs.find(run => run.kind === 'workflow');
        if (!roundRun) throw new Error('Review did not record its round Workflow');
        originalRunId = roundRun.runId;
        return { runId: roundRun.runId };
      },
    });
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
      defaults: { agentTarget, approvalProfileId: null, permissionMode: 'read-only', conversation: { kind: 'origin_session' } },
      blocks: [
        { kind: 'action', id: 'initial-review', actionId: 'review.start', input: {
          target: { kind: 'literal', value: { kind: 'detached' } },
          cwd: { kind: 'literal', value: workspace.directory },
          scope: { kind: 'literal', value: 'repository' },
          instructions: { kind: 'literal', value: 'Review the repository' },
          reviewers: { kind: 'literal', value: reviewers },
        } },
        { kind: 'step', id: 'choose-repeat', document: { text: 'Select the completed Review Run.', references: [], attachments: [] },
          input: [{ kind: 'result', producer: { blockId: 'initial-review', scope: { kind: 'current' } }, path: [] }],
          result: { kind: 'json', schema: { type: 'object', properties: { runId: { type: 'string' } },
            required: ['runId'], additionalProperties: false } } },
        { kind: 'action', id: 'repeat-review', actionId: 'review.new_round', input: {
          runId: { kind: 'result', producer: { blockId: 'choose-repeat', scope: { kind: 'current' } }, path: ['runId'] },
        } },
      ],
    });
    const parent = await accepted(definition);
    const outcome = await h.runAccepted({ ...parent, origin: { kind: 'direct',
      ...parent.origin, actionPolicy: { authority: 'account_automation',
        approvalProfileId: null, approvalProfileSource: 'workflow' } } }, true, parentRunId);
    const steps = h.store.list().filter(row => row.runId === parentRunId);
    const diagnostic = JSON.stringify({ state: outcome.state, reason: outcome.reason, unexpectedApprovals,
      steps: steps.map(({ blockId, lifecycle, reason, failureCause }) => ({ blockId, lifecycle, reason, failureCause })) });
    expect(h.launches.filter(({ request }) => request.intent === 'review').length, diagnostic).toBeGreaterThanOrEqual(2);
    expect(reviewRound, diagnostic).toBeDefined();
    const repeated = steps.find(row => row.blockId === 'repeat-review');
    expect(repeated, diagnostic).toMatchObject({ lifecycle: 'completed', result: {
      admission: 'created', run: { id: expect.any(String), ownerAccountId: 'account' },
    } });
    expect(repeated?.result).not.toMatchObject({ run: { id: originalRunId } });
    expect(outcome, diagnostic).toMatchObject({ state: 'succeeded' });
  });

  it('admits an unresolved Review roster at invocation through the ordinary depth policy', async () => {
    const h = harness({ workDepthLimit: 1, session: () => [{ kind: 'engine', engineId: engine }] });
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
      defaults: { agentTarget, permissionMode: 'read-only', conversation: { kind: 'origin_session' } },
      blocks: [
        { kind: 'step', id: 'choose', document: { text: 'Choose reviewers', references: [], attachments: [] },
          result: { kind: 'json', schema: { type: 'array', items: { type: 'object' } } } },
        { kind: 'action', id: 'review', actionId: 'review.start', input: {
          scope: { kind: 'literal', value: 'repository' }, instructions: { kind: 'literal', value: 'Review once.' },
          reviewers: { kind: 'result', producer: { blockId: 'choose', scope: { kind: 'current' } }, path: [] },
        } },
      ],
    });
    const snapshot = await accepted(definition, {}, true, false, {
      admission: { kind: 'agent', admitLeaf: async leaf => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        readWorkflowRunLeafStartRequestV1(leaf), {
          caller: { kind: 'originless', runId: 'author', runDepth: 0 }, baseline: { machineId: workspace.machineId, directory: workspace.directory },
          ledSubtreeSessionIds: [], roles: {}, callerPermissionCeiling: 'read-only', workDepthLimit: 1,
        }) },
    });
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'failed', reason: 'work_depth_exceeded' });
    expect(h.launches).toEqual([]);
  });

  it('executes a frozen multipass Review panel after the starter changes', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }, { verdict: 'converged' }], session: (id) => {
      expect(id).toBe('verify'); return 'verified';
    } });
    // Keep the earlier panel topology with the current Review Action operand.
    const snapshot = await accepted(historicalReview(), { reviewers: engineReviewers([engine]) });
    await expect(h.runAccepted(snapshot)).resolves.toMatchObject({ state: 'succeeded',
      finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.events).toEqual(['review', 'check', 'verify', 'review', 'check']);
    expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(2);
    expect(h.sessionTargets).toEqual(['origin']);
  });
  it.each([
    { scenario: 'zero automatic rounds', correction: 'zero', reviewRounds: 1, fixTurns: 0 },
    { scenario: 'a reopened Preset start with zero rounds', correction: 'birth', reviewRounds: 1, fixTurns: 0 },
    { scenario: 'nobody confirmed', correction: 'none', reviewRounds: 1, fixTurns: 0 },
    { scenario: 'work unchanged', correction: 'unchanged', reviewRounds: 1, fixTurns: 1 },
    { scenario: 'retained finding was addressed', correction: 'addressed', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'acceptance was withdrawn during correction', correction: 'withdrawn', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached', correction: 'limit', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached and continuation leaves work unchanged', correction: 'limit-unchanged', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached and another round changes reviewer options', correction: 'limit-options', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached and changed reviewer options leave work unchanged', correction: 'limit-options-unchanged', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached and a reviewer is retried', correction: 'limit-retry', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached and the person resolves the finding', correction: 'limit-resolved', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'two groups fix the same checkout without commits', correction: 'groups', reviewRounds: 2, fixTurns: 2 },
  ] as const)('reopens Improve after $scenario', async ({ correction, reviewRounds, fixTurns }) =>
    runWithScmAccountScope('improve-review', () => runWithRealGitScmRuntime(async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'improve-review-'));
      onTestFinished(() => rm(cwd, { force: true, recursive: true }));
      runGit(cwd, ['init', '-b', 'main']);
      await writeFile(join(cwd, 'a.ts'), 'export const original = true;\n');
      runGit(cwd, ['add', 'a.ts']);
      runGit(cwd, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
      await writeFile(join(cwd, 'a.ts'), 'export const original = false;\n');

      let reviewId = 'unassigned';
      const fixed = new Set<string>();
      const paths = correction === 'groups' ? ['left/a.ts', 'right/b.ts'] : ['a.ts'];
      for (const path of paths.filter(path => path.includes('/'))) {
        await mkdir(join(cwd, path.split('/')[0]!), { recursive: true });
        await writeFile(join(cwd, path), 'export const original = false;\n');
      }
      const initialHead = runGit(cwd, ['rev-parse', 'HEAD']).trim();
      const turns: string[] = [];
      const reviewsAtCorrection: number[] = [];
      const atLimit = correction.startsWith('limit');
      const reviewerCount = correction === 'limit-retry' ? 2 : 1;
      const changedOptions = correction === 'limit-options' || correction === 'limit-options-unchanged'
        ? { check: 'selected check' } : undefined;
      const replayLeavesWorkUnchanged = correction === 'limit-unchanged' || correction === 'limit-options-unchanged';
      const correctionComparisons: z.infer<typeof ScmComparisonCaptureInputSchema>[] = [];
      const page = new AbortController();
      let projectLimit = 1;
      const { resolveSessionBirthSettingsV1 } = await import('@happier-dev/protocol/teams/managedDefaults');
      const { buildCommittedLaunchMetadata } = await import('@happier-dev/agents/session/state/metadataWriters');
      const birth = correction === 'birth' ? resolveSessionBirthSettingsV1({
        nearer: [{ source: 'preset', settings: { automaticFixRounds: { maxRounds: 0 } } }],
        projectDefaults: { settings: { automaticFixRounds: { maxRounds: 1 } } },
        memberDefaults: { settings: { automaticFixRounds: { maxRounds: 4 } } },
      }, {}, { record: {} }) : undefined;
      const sourceMetadata = birth && JSON.parse(JSON.stringify(buildCommittedLaunchMetadata({ options: birth }).work));
      const h = harness({ projectDirectory: cwd, realReviewComparison: true, sourceMetadata,
        ...(correction === 'none' ? { onReviewCreated: () => {
          expect(h.launches).toHaveLength(0);
          page.abort(createSocketRpcAbortError());
        } } : {}),
        readReviewManagedDefaults: async () => ({
          projectDefaults: { settings: { automaticFixRounds: { maxRounds: projectLimit } } },
          memberDefaults: { settings: { automaticFixRounds: { maxRounds: 4 } } },
          teamDefaults: { team: {
            settings: { automaticFixRounds: { maxRounds: 7 } },
            ...(correction === 'limit-options' ? { fixedSettings: { automaticFixRounds: { maxRounds: 1 } } } : {}),
          }, groups: {} },
        }),
        prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
          inspectLocation: async ({ candidatePath }) => ({
            inspection: { rootPath: runGit(candidatePath, ['rev-parse', '--show-toplevel']).trim() },
          }),
        }),
        observeReviewComparison: input => {
          if (!input.comparisonId && input.source?.kind === 'workingTree' && input.source.baseOid) correctionComparisons.push(input);
        },
        reviewCounts: { total: paths.length, needsDecision: correction === 'none' ? 1 : 0 },
        comments: () => paths.map((path, index) => ReviewCommentV1Schema.parse({
          v: 1, id: path, accountId: 'account', reviewId, findingId: path, findingIdentity: String(index).repeat(64),
          finding: { id: path, title: 'Unchecked input', filePath: path, severity: 'high', category: 'correctness',
            summary: 'Validate before reading.' }, workspace: { machineId: workspace.machineId, path: cwd },
          anchor: { kind: 'file', filePath: path }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.',
          bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: path, transitions: [],
          author: { kind: 'user', userId: 'account' },
          state: (correction === 'groups' || correction === 'limit-resolved') && fixed.has(path) ? 'resolved' : 'open',
          ...(correction === 'none' ? {} : { reviewTriageStatus: correction === 'withdrawn' && fixed.has(path) ? 'defer' : 'accept' }),
          serverRevision: 1, createdAt: 1, updatedAt: 1,
          ...(correction === 'addressed' || correction === 'withdrawn' ? { appearances: [{ roundOrdinal: 1, reviewerId: 'step-1-reviewer-1', runId: 'first-review' }] } : {}),
        })),
        session: async (_, input) => {
          if (correction === 'groups') {
            const path = paths[turns.length]!;
            expect(input.text).toContain(path);
            expect(input.text).not.toContain(paths[1 - turns.length]!);
            if (turns.length) expect(await readFile(join(cwd, turns[0]!), 'utf8')).toContain('fixed');
            turns.push(path);
            await writeFile(join(cwd, path), 'export const fixed = true;\n');
            fixed.add(path);
          }
          if (atLimit) {
            reviewsAtCorrection.push(h.launches.filter(({ request }) => request.intent === 'review').length);
            if (!replayLeavesWorkUnchanged || reviewsAtCorrection.length === 1) {
              await writeFile(join(cwd, 'a.ts'), 'export const original = ' + (reviewsAtCorrection.length + 1) + ';\n');
            }
          }
          if (correction === 'addressed' || correction === 'withdrawn') {
            await writeFile(join(cwd, 'a.ts'), 'export const original = 2;\n');
            fixed.add('a.ts');
          }
          return 'Finished the fix attempt.';
        },
      });
      const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
        defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        externalActionTarget: { kind: 'session', sessionId: 'origin' }, signal: page.signal } as const;
      const start = await h.executeAction('review.start', {
        sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pending change.', then: 'improve',
        ...(correction === 'limit' || correction === 'birth' ? {} : { automaticFixRounds: correction === 'addressed' || correction === 'withdrawn'
          || correction === 'limit-options' ? 2 : correction === 'zero' ? 0 : 1 }),
        reviewers: [engine, otherEngine].slice(0, reviewerCount).map(engineId => ({ kind: 'engine', engineId })),
      }, ui);
      expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!start.ok) throw new Error('Review admission failed');
      const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: { reviewId: string } };
      reviewId = reviewRound.reviewId;
      const outcome = await h.runRetained(run.id);
      const incomplete = h.store.list().filter(row => row.lifecycle !== 'completed')
        .map(row => ({ blockId: row.blockId, lifecycle: row.lifecycle, reason: row.reason, issues: row.validationIssues }));
      expect(outcome, JSON.stringify(incomplete)).toMatchObject({ state: 'succeeded' });
      if (correction === 'groups') {
        expect(turns).toEqual(paths);
        expect(correctionComparisons).toHaveLength(1);
        expect(runGit(cwd, ['rev-parse', 'HEAD']).trim()).toBe(initialHead);
      }
      const stopReason = correction === 'addressed' || correction === 'groups' ? 'confirmed_findings_fixed'
        : correction === 'none' ? 'nothing_confirmed'
          : correction === 'withdrawn' ? 'no_confirmed_findings' : null;
      if (stopReason) {
        const decision = { kind: 'decision', value: stopReason };
        expect(outcome.finalOutput).toEqual(decision);
        const opened = await h.executeAction('workflow.run.get', { runId: run.id, includeUsage: false },
          { surface: 'ui', serverId: 'home', authority: 'present_user' });
        expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, result: { run: { state: 'succeeded' }, result: decision } });
      }
      if (correction === 'zero' || correction === 'birth') {
        expect(outcome.finalOutput).toEqual({ kind: 'exhausted', rounds: 1 });
        const reopened = await h.executeAction('workflow.run.get', { runId: run.id, includeUsage: false },
          { surface: 'ui', serverId: 'home', authority: 'present_user' });
        expect(reopened).toMatchObject({ ok: true, result: { run: { state: 'succeeded' },
          result: { kind: 'exhausted', rounds: 1 } } });
      }
      if (atLimit) expect(outcome.finalOutput).toEqual({ kind: 'exhausted', rounds: 2 });
      if (correction === 'unchanged') expect(outcome.finalOutput).toEqual({ kind: 'decision', value: 'unchanged_work' });
      const rounds = (await h.readReview(reviewId))?.rounds;
      expect(rounds).toEqual(Array.from({ length: reviewRounds }, (_, i) =>
        expect.objectContaining({ ordinal: i + 1, state: 'completed', comparisonId: expect.any(String) })));
      expect(h.sessionInputs).toHaveLength(fixTurns);
      const turnPurposes = h.store.list().filter(row => row.runId === run.id && row.input?.turnPurpose)
        .map(row => ({ purpose: row.input?.turnPurpose, execution: row.execution }));
      expect(turnPurposes).toEqual(Array.from({ length: fixTurns }, () => ({
        purpose: 'improve_fix', execution: expect.objectContaining({ kind: 'session', sessionId: 'origin' }),
      })));
      const launchedReviewers = () => h.launches.filter(({ request }) => request.intent === 'review');
      const priorLaunchCount = reviewRounds * reviewerCount;
      expect(launchedReviewers()).toHaveLength(priorLaunchCount);

      if (atLimit) {
        projectLimit = 6;
        if (correction === 'limit-resolved') fixed.add('a.ts');
        const next = await h.executeAction('review.new_round', { runId: run.id, continuedReviewId: reviewId,
          ...(correction === 'limit-retry' ? { reviewerIds: ['step-1-reviewer-2'] } : {}),
          ...(changedOptions ? { reviewers: { 'step-1-reviewer-1': { kind: 'options', options: changedOptions } } } : {}),
        }, { ...ui, externalActionTarget: { kind: 'machine', machineId: workspace.machineId } });
        expect(next, JSON.stringify(next)).toMatchObject({ ok: true, result: { admission: 'created' } });
        if (!next.ok) throw new Error('Review continuation admission failed');
        const nextRunId = (next.result as { run: { id: string } }).run.id;
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        const continued = await h.runRetained(nextRunId);
        expect(continued.state).toBe('succeeded');
        const reviewedAfterReplay = launchedReviewers().slice(priorLaunchCount);
        const reopened = (await h.readReview(reviewId))?.rounds;
        if (correction === 'limit-resolved') {
          expect(continued.finalOutput).toEqual({ kind: 'decision', value: 'no_confirmed_findings' });
          expect(reviewsAtCorrection).toEqual([1]);
          expect(reviewedAfterReplay).toHaveLength(0);
          expect(reopened).toEqual(rounds);
        } else if (correction === 'limit-retry') {
          expect(reviewsAtCorrection).toEqual([2]);
          expect(reviewedAfterReplay).toHaveLength(1);
          expect(reopened).toEqual([
            ...rounds!,
            expect.objectContaining({ ordinal: 3, state: 'completed', reviewerIds: ['step-1-reviewer-2'] }),
          ]);
        } else {
          expect(reviewsAtCorrection).toEqual([1, 2]);
          if (replayLeavesWorkUnchanged) {
            expect(continued.finalOutput).toEqual({ kind: 'decision', value: 'unchanged_work' });
            expect(reviewedAfterReplay).toHaveLength(0);
            expect(reopened).toEqual(rounds);
          } else {
            expect(continued.finalOutput).toMatchObject({ kind: 'exhausted' });
            expect(reviewedAfterReplay).toHaveLength(1);
            if (changedOptions) expect(reviewedAfterReplay[0]?.request.intentInput).toMatchObject({
              reviewers: [{ kind: 'engine', engineId: engine, options: changedOptions }],
            });
            expect(reopened).toEqual([
              ...rounds!,
              expect.objectContaining({ ordinal: 3, state: 'completed', comparisonId: expect.any(String) }),
            ]);
          }
        }
      }
    })));
  it.each([
    { interruption: 'the first correction fails', stop: false, state: 'interrupted', reason: 'session_input_failed' },
    { interruption: 'the person stops the active correction', stop: true, state: 'cancelled', reason: 'session_input_cancelled' },
  ] as const)('ends Improve when $interruption and leaves the second group untouched', async ({ stop, state, reason }) =>
    runWithScmAccountScope('improve-correction-interruption', () => runWithRealGitScmRuntime(async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'improve-correction-interruption-'));
      onTestFinished(() => rm(cwd, { force: true, recursive: true }));
      const paths = ['left/input.ts', 'right/output.ts'];
      runGit(cwd, ['init', '-b', 'main']);
      for (const [index, path] of paths.entries()) {
        await mkdir(join(cwd, index === 0 ? 'left' : 'right'));
        await writeFile(join(cwd, path), 'export const original = true;\n');
      }
      runGit(cwd, ['add', ...paths]);
      runGit(cwd, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
      for (const path of paths) await writeFile(join(cwd, path), 'export const original = false;\n');

      let findings: readonly ReviewCommentV1[] = [];
      const activeCorrection = Promise.withResolvers<string>();
      const stoppedInputs: { sessionId: string; localInputId: string }[] = [];
      const h = harness({
        projectDirectory: cwd, realReviewComparison: true, reviewCounts: { total: paths.length, needsDecision: 0 },
        comments: () => findings,
        observeSessionInput: async ({ sessionId, localId, signal, onInputMaterialized }) => {
          if (!stop) {
            await onInputMaterialized?.(1);
            return { ok: true, sessionId, localId, result: { kind: 'fulfilled', outcome: { kind: 'failed' } } };
          }
          if (stoppedInputs.some(input => input.localInputId === localId)) {
            return { ok: true, sessionId, localId, result: { kind: 'fulfilled', outcome: { kind: 'cancelled' } } };
          }
          expect(signal).toBeDefined();
          const stopped = Promise.withResolvers<void>();
          signal!.addEventListener('abort', () => stopped.resolve(), { once: true });
          await onInputMaterialized?.(1);
          activeCorrection.resolve(localId);
          await stopped.promise;
          return { ok: false, code: 'cancelled' };
        },
        originSessionInput: {
          withdraw: async () => 'dispatched',
          cancelDispatched: async input => { stoppedInputs.push(input); },
        },
      });
      const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default' } as const;
      const start = await h.executeAction('review.start', {
        sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pending change.', then: 'improve', automaticFixRounds: 1,
        reviewers: [{ kind: 'engine', engineId: engine }],
      }, { ...ui, defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        externalActionTarget: { kind: 'session', sessionId: 'origin' } });
      expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!start.ok) throw new Error('Review admission failed');
      const { run, reviewRound: { reviewId } } = start.result as { run: { id: string; revision: number }; reviewRound: { reviewId: string } };
      findings = paths.map((path, index) => ReviewCommentV1Schema.parse({
        v: 1, id: path, accountId: 'account', reviewId, findingId: path, findingIdentity: String(index).repeat(64),
        finding: { id: path, title: 'Unchecked input', filePath: path, severity: 'high', category: 'correctness',
          summary: 'Validate before reading.' }, workspace: { machineId: workspace.machineId, path: cwd },
        anchor: { kind: 'file', filePath: path }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.',
        bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: path, transitions: [],
        author: { kind: 'user', userId: 'account' }, state: 'open', reviewTriageStatus: 'accept',
        serverRevision: 1, createdAt: 1, updatedAt: 1,
      }));
      const listFindings = () => h.executeAction('reviews.comments.list', { reviewId }, ui);
      const before = await listFindings();
      expect(before).toMatchObject({ ok: true, result: { items: findings } });
      const outcome = h.runRetained(run.id);
      if (stop) {
        const localInputId = await Promise.race([
          activeCorrection.promise,
          outcome.then(result => { throw new Error(`Improve ended before correction: ${JSON.stringify(result)}`); }),
        ]);
        await expect(h.executeAction('workflow.run.cancel', { runId: run.id, expectedRevision: run.revision }, ui))
          .resolves.toMatchObject({ ok: true, result: { intent: 'cancel_requested' } });
        await expect(outcome).resolves.toMatchObject({ state, reason });
        expect(stoppedInputs).toEqual([{ sessionId: 'origin', localInputId }]);
      } else {
        await expect(outcome).resolves.toMatchObject({ state, reason });
      }
      const correctionPrompts = [...new Set(h.sessionInputs.map(input => input.text))];
      expect(correctionPrompts).toEqual([expect.stringContaining(paths[0])]);
      expect(correctionPrompts[0]).not.toContain(paths[1]);
      expect((await h.readReview(reviewId))?.rounds).toEqual([expect.objectContaining({ ordinal: 1, state: 'completed' })]);
      expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(1);
      await expect(listFindings()).resolves.toEqual(before);
    })));
  it('keeps Improve in its admitted Session when another editor changes the Review comparison placement', async () =>
    runWithScmAccountScope('improve-edited-placement', () => runWithRealGitScmRuntime(async () => {
      const directory = await mkdtemp(join(tmpdir(), 'improve-edited-placement-'));
      onTestFinished(() => rm(directory, { force: true, recursive: true }));
      const cwd = join(directory, 'admitted');
      const other = join(directory, 'other');
      const files = ['first.ts', 'second.ts'];
      for (const checkout of [cwd, other]) {
        await mkdir(checkout);
        runGit(checkout, ['init', '-b', 'main']);
        for (const file of files) await writeFile(join(checkout, file), 'export const original = true;\n');
        runGit(checkout, ['add', ...files]);
        runGit(checkout, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
      }
      for (const file of files) await writeFile(join(cwd, file), 'export const original = false;\n');

      let reviewId = 'unassigned';
      let fixes = 0;
      const liveCaptures: { cwd: string; sessionId?: string; target?: ActionExecutorContext['externalActionTarget'] }[] = [];
      const h: ReturnType<typeof harness> = harness({
        projectDirectory: cwd, realReviewComparison: true,
        observeReviewComparison: (input, context) => {
          if (!input.comparisonId) liveCaptures.push({ cwd: input.cwd, sessionId: input.sessionId, target: context.externalActionTarget });
        },
        reviewCounts: () => ({ total: fixes < files.length ? 1 : 0, needsDecision: 0 }),
        comments: () => {
          const file = files[fixes];
          return file ? [ReviewCommentV1Schema.parse({
            v: 1, id: file, accountId: 'account', reviewId, findingId: file, findingIdentity: String(fixes).repeat(64),
            finding: { id: file, title: 'Unchecked input', filePath: file, severity: 'high', category: 'correctness',
              summary: 'Validate before reading.' }, workspace: { machineId: workspace.machineId, path: cwd },
            anchor: { kind: 'file', filePath: file }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.',
            bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: file, transitions: [],
            author: { kind: 'user', userId: 'account' }, state: 'open', reviewTriageStatus: 'accept',
            serverRevision: 1, createdAt: 1, updatedAt: 1,
          })] : [];
        },
        observeNativeStart: async (_sessionId, request) => {
          if (request.intent === 'review' && fixes === 1) moveStoredComparison(2);
        },
        session: async (_, input) => {
          const file = files[fixes++];
          if (!file) throw new Error('Unexpected third correction');
          expect(input.text).toContain(file);
          expect(input.text).not.toContain(files[fixes === 1 ? 1 : 0]);
          await writeFile(join(cwd, file), 'export const fixed = true;\n');
          if (fixes === 1) moveStoredComparison(1);
          return 'Finished the fix attempt.';
        },
      });
      function moveStoredComparison(ordinal: number) {
        h.editReviewBody(reviewId, body => ({ ...body, rounds: body.rounds.map(round => {
          if (round.ordinal !== ordinal || !round.comparisonCapture) return round;
          const capture = round.comparisonCapture;
          return { ...round, comparisonCapture: { target: { kind: 'machine', machineId: 'other-machine' },
            input: { ...capture.input, sessionId: 'other-session', cwd: other } } };
        }) }));
      }
      const start = await h.executeAction('review.start', {
        sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pending change.', then: 'improve', automaticFixRounds: 2,
        reviewers: [{ kind: 'engine', engineId: engine }],
      }, { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
        defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        externalActionTarget: { kind: 'session', sessionId: 'origin' } });
      expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!start.ok) throw new Error('Review admission failed');
      const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: { reviewId: string } };
      reviewId = reviewRound.reviewId;
      const outcome = await h.runRetained(run.id);
      const failures = h.store.list().filter(row => row.lifecycle === 'failed').map(row => ({ block: row.blockId, reason: row.reason }));
      expect(outcome, JSON.stringify(failures)).toMatchObject({
        state: 'succeeded', finalOutput: { kind: 'decision', value: 'no_confirmed_findings' },
      });
      expect((await h.readReview(reviewId))?.rounds.slice(0, 2).map(round => round.comparisonCapture)).toEqual(files.map(() =>
        expect.objectContaining({ target: { kind: 'machine', machineId: 'other-machine' },
          input: expect.objectContaining({ cwd: other, sessionId: 'other-session' }) })));
      expect(h.sessionInputs.map(input => input.sessionId)).toEqual(['origin', 'origin']);
      const comparisonPlacement = { cwd, sessionId: 'origin' };
      const retainedPlacement = { ...comparisonPlacement, target: { kind: 'machine', machineId: workspace.machineId } };
      expect(liveCaptures).toEqual([expect.objectContaining(comparisonPlacement), retainedPlacement, retainedPlacement]);
      for (const file of files) {
        expect(await readFile(join(cwd, file), 'utf8')).toContain('fixed');
        expect(await readFile(join(other, file), 'utf8')).toContain('original = true');
      }
    })));

  it('routes findings to their own Project and refuses a finding from another folder', async () =>
    runWithScmAccountScope('improve-projects', () => runWithRealGitScmRuntime(async () => {
      const parent = await mkdtemp(join(tmpdir(), 'improve-projects-'));
      onTestFinished(() => rm(parent, { force: true, recursive: true }));
      const projects = [join(parent, 'first'), join(parent, 'second')];
      for (const cwd of projects) {
        await mkdir(cwd);
        runGit(cwd, ['init', '-b', 'main']);
        await writeFile(join(cwd, 'shared.ts'), 'original\n');
        runGit(cwd, ['add', 'shared.ts']);
        runGit(cwd, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
        await writeFile(join(cwd, 'shared.ts'), 'pending\n');
      }
      const fixFolders: string[] = [];
      const improve = async (cwd: string, findingFolder: string) => {
        let reviewId = 'unassigned';
        let pending = true;
        const h = harness({ projectDirectory: cwd, realReviewComparison: true, comments: () => pending ? [ReviewCommentV1Schema.parse({
          v: 1, id: 'finding', accountId: 'account', reviewId, findingId: 'finding', findingIdentity: 'a'.repeat(64),
          finding: { id: 'finding', title: 'Unchecked input', filePath: 'shared.ts', severity: 'high', category: 'correctness',
            summary: 'Validate before reading.' },
          workspace: { machineId: workspace.machineId, path: findingFolder },
          anchor: { kind: 'file', filePath: 'shared.ts' }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.',
          bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: 'finding', transitions: [],
          author: { kind: 'user', userId: 'account' }, state: 'open', reviewTriageStatus: 'accept',
          serverRevision: 1, createdAt: 1, updatedAt: 1,
        })] : [], session: async (_, fix) => {
          expect(fix.text).toContain('shared.ts');
          fixFolders.push(cwd);
          await writeFile(join(cwd, 'shared.ts'), 'fixed\n');
          pending = false;
          return 'Fixed';
        } });
        const start = await h.executeAction('review.start', {
          sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pending change.', then: 'improve', automaticFixRounds: 1,
          reviewers: [{ kind: 'engine', engineId: engine }],
        }, { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
          defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
          externalActionTarget: { kind: 'session', sessionId: 'origin' } });
        if (!start.ok) throw new Error(JSON.stringify(start));
        const admitted = start.result as { run: { id: string }; reviewRound: { reviewId: string } };
        reviewId = admitted.reviewRound.reviewId;
        const result = await h.runRetained(admitted.run.id);
        return { result, invocations: h.store.list() };
      };
      const refused = await improve(projects[0]!, projects[1]!);
      expect(refused.result).toMatchObject({ state: 'interrupted', reason: 'workspace_unavailable' });
      expect(fixFolders).toEqual([]);
      for (const project of projects) {
        const { result, invocations } = await improve(project, project);
        expect(result).toMatchObject({ state: 'succeeded' });
        expect(invocations).toContainEqual(expect.objectContaining({ blockId: 'fix-group', lifecycle: 'completed',
          workspace: expect.objectContaining({ descriptor: expect.objectContaining({ directory: project }) }) }));
      }
      expect(fixFolders).toEqual(projects);
    })));
  it('refuses Improve before correction when Review has no retained Git comparison', async () => {
    const h = harness({});
    const result = await h.executeAction('review.start', {
      sessionId: 'origin', scope: 'repository', instructions: 'Review the repository.', then: 'improve',
      reviewers: [{ kind: 'engine', engineId: engine }],
    }, { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' } });
    expect(result).toMatchObject({ ok: false, errorCode: 'workspace_unavailable', effectAttempted: false });
    expect(h.launches).toHaveLength(0);
  });
  it('refuses Improve before creating a Review when the comparison is in a nested folder of the Session', async () =>
    runWithScmAccountScope('improve-placement', () => runWithRealGitScmRuntime(async () => {
      const sessionDirectory = await mkdtemp(join(tmpdir(), 'improve-placement-'));
      onTestFinished(() => rm(sessionDirectory, { force: true, recursive: true }));
      const nestedDirectory = join(sessionDirectory, 'nested');
      await mkdir(nestedDirectory);
      runGit(sessionDirectory, ['init', '-b', 'main']);
      await writeFile(join(nestedDirectory, 'input.ts'), 'export const original = true;\n');
      runGit(sessionDirectory, ['add', 'nested/input.ts']);
      runGit(sessionDirectory, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
      await writeFile(join(nestedDirectory, 'input.ts'), 'export const original = false;\n');

      const h = harness({ projectDirectory: sessionDirectory, realReviewComparison: true });
      const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
        defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        externalActionTarget: { kind: 'session', sessionId: 'origin' } } as const;
      const startImprove = (cwd: string) => h.executeAction('review.start', {
        sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pending change.', then: 'improve',
        reviewers: [{ kind: 'engine', engineId: engine }],
      }, ui);
      const accepted = await startImprove(sessionDirectory);
      expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!accepted.ok) throw new Error('Review admission failed');
      const { run } = accepted.result as { run: { id: string } };
      expect(await h.runRetained(run.id)).toMatchObject({ state: 'succeeded' });
      const created = h.readReviewTransportCounts().creates;
      expect(created).toBe(1);

      const refused = await startImprove(nestedDirectory);
      expect.soft(refused).toMatchObject({ ok: false, errorCode: 'workspace_unavailable', effectAttempted: false });
      expect(h.readReviewTransportCounts().creates).toBe(created);
    })));
  it.each([
    { layout: 'sibling linked checkout', compatible: false },
    { layout: 'nested linked checkout', compatible: false },
    { layout: 'subdirectory in the same checkout', compatible: true },
  ])('admits Improve with a saved comparison only in the same checkout ($layout)', async ({ layout, compatible }) =>
    runWithScmAccountScope('improve-worktree-placement', () => runWithRealGitScmRuntime(async () => {
      const directory = await mkdtemp(join(tmpdir(), 'improve-worktree-placement-'));
      onTestFinished(() => rm(directory, { force: true, recursive: true }));
      const origin = join(directory, 'origin');
      const nested = layout === 'nested linked checkout';
      const linked = join(nested ? origin : directory, 'linked');
      await mkdir(origin);
      runGit(origin, ['init', '-b', 'main']);
      await writeFile(join(origin, 'input.ts'), 'export const original = true;\n');
      runGit(origin, ['add', 'input.ts']);
      runGit(origin, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
      if (compatible) await mkdir(join(origin, 'local'));
      else runGit(origin, ['worktree', 'add', '-b', 'linked', linked]);
      const sessionDirectory = compatible ? join(origin, 'local') : nested ? linked : origin;
      const comparisonDirectory = compatible || nested ? origin : linked;
      await writeFile(join(comparisonDirectory, 'input.ts'), 'export const original = false;\n');

      const h = harness({ projectDirectory: sessionDirectory, realReviewComparison: true });
      const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
        defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        externalActionTarget: { kind: 'session', sessionId: 'origin' } } as const;
      const source = { kind: 'workingTree', area: 'pending' } as const;
      const saved = await h.executeAction('scm.diffSummary.capture', { sessionId: 'origin', cwd: comparisonDirectory, source }, ui);
      expect(saved).toMatchObject({ ok: true, result: { success: true } });
      if (!saved.ok) throw new Error('Comparison capture failed');
      const comparison = ScmComparisonCaptureOutputSchema.parse(saved.result);
      if (!comparison.success) throw new Error('Comparison capture unavailable');
      const result = await h.executeAction('review.start', {
        sessionId: 'origin', cwd: sessionDirectory, scope: 'changes', instructions: 'Review the pending change.', then: 'improve',
        comparisonId: comparison.comparison.id, source, reviewers: [{ kind: 'engine', engineId: engine }],
      }, ui);
      if (compatible) {
        expect(result).toMatchObject({ ok: true, result: { admission: 'created' } });
        if (!result.ok) throw new Error('Review admission failed');
        const { run } = result.result as { run: { id: string } };
        expect(await h.runRetained(run.id)).toMatchObject({ state: 'succeeded' });
        expect(h.readReviewTransportCounts().creates).toBe(1);
      } else {
        expect.soft(result).toMatchObject({ ok: false, errorCode: 'workspace_unavailable', effectAttempted: false });
        expect(h.readReviewTransportCounts().creates).toBe(0);
      }
    })));
  it.each(['at the captured head', 'at another commit', 'with uncommitted changes', 'with only the comparison ID'] as const)(
    'admits Improve with a saved pull request only at its clean head (%s)', async (checkout) =>
      runWithScmAccountScope('improve-pull-request', () => runWithRealGitScmRuntime(async () => {
        const cwd = await mkdtemp(join(tmpdir(), 'improve-pull-request-'));
        onTestFinished(() => rm(cwd, { force: true, recursive: true }));
        runGit(cwd, ['init', '-b', 'main']);
        const git = (...args: string[]) => runGit(cwd, args).trim();
        const commit = async (path: string, text: string) => {
          await writeFile(join(cwd, path), text);
          git('add', path);
          git('-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', path);
          return git('rev-parse', 'HEAD');
        };
        const before = await commit('input.ts', 'export const original = 0;\n');
        const head = await commit('input.ts', 'export const original = 1;\n');
        const locator = { providerId: 'github', repository: 'owner/repo', number: 17 };
        const source = { kind: 'pullRequest', locator: { ...locator, sourceAction: {
          action: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles }, input: {},
        } } } as const;
        const captures: z.infer<typeof ScmComparisonCaptureInputSchema>[] = [];
        let reviewId = '';
        let fixSent = false;
        const h = harness({
          projectDirectory: cwd, realReviewComparison: true,
          prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
            inspectLocation: async ({ candidatePath }) => ({
              inspection: { rootPath: runGit(candidatePath, ['rev-parse', '--show-toplevel']).trim() },
            }),
          }),
          observeReviewComparison: input => captures.push(input),
          readPullRequestComparisonPage: async ({ projection }) => projection === 'head'
            ? { kind: 'pullRequestHead', locator, headOid: head }
            : { kind: 'changedFiles', rows: [{ path: 'input.ts', status: 'modified', diffAvailable: true,
              evidence: { state: 'available', patch: '@@ -1 +1 @@\n-export const original = 0;\n+export const original = 1;\n' } }],
              omittedRowCount: 0, projectionTruncated: false,
              comparison: { locator, beforeOid: before, baseOid: before, headOid: head, totalFileCount: 1, enumeratedFileCount: 1,
                freshness: 'current', inventory: 'complete', content: 'complete', reasons: [] } },
          reviewCounts: { total: 1, needsDecision: 0 },
          comments: () => [ReviewCommentV1Schema.parse({
            v: 1, id: 'input.ts', accountId: 'account', reviewId, findingId: 'input.ts', findingIdentity: 'a'.repeat(64),
            finding: { id: 'input.ts', title: 'Unchecked input', filePath: 'input.ts', severity: 'high', category: 'correctness',
              summary: 'Validate before reading.' }, workspace: { machineId: workspace.machineId, path: cwd },
            anchor: { kind: 'file', filePath: 'input.ts' }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.',
            bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: 'input.ts', transitions: [],
            author: { kind: 'user', userId: 'account' }, state: fixSent ? 'resolved' : 'open', reviewTriageStatus: 'accept',
            serverRevision: 1, createdAt: 1, updatedAt: 1,
          })],
          session: async () => {
            await commit('fix.ts', 'export const fixed = true;\n');
            fixSent = true;
            return 'Finished the fix attempt.';
          },
        });
        const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
          defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
          externalActionTarget: { kind: 'session', sessionId: 'origin' } } as const;
        const saved = await h.executeAction('scm.diffSummary.capture', { sessionId: 'origin', cwd, source }, ui);
        expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, result: { success: true, comparison: { endpoints: { before, after: head } } } });
        if (!saved.ok) throw new Error('Comparison capture failed');
        const comparison = ScmComparisonCaptureOutputSchema.parse(saved.result);
        if (!comparison.success) throw new Error('Comparison capture unavailable');

        if (checkout === 'at another commit') await commit('other.ts', 'export const other = true;\n');
        if (checkout === 'with uncommitted changes') await writeFile(join(cwd, 'local.ts'), 'export const local = true;\n');
        const start = await h.executeAction('review.start', {
          sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pull request.', then: 'improve',
          comparisonId: comparison.comparison.id, ...(checkout === 'with only the comparison ID' ? {} : { source }),
          automaticFixRounds: 2, reviewers: [{ kind: 'engine', engineId: engine }],
        }, ui);
        if (checkout === 'at another commit' || checkout === 'with uncommitted changes') {
          expect(start).toMatchObject({ ok: false, errorCode: 'workspace_unavailable', effectAttempted: false });
          expect(h.readReviewTransportCounts().creates).toBe(0);
          return;
        }

        expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
        if (!start.ok) throw new Error('Review admission failed');
        const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: { reviewId: string } };
        reviewId = reviewRound.reviewId;
        const outcome = await h.runRetained(run.id);
        expect(outcome, JSON.stringify(h.store.list().filter(row => row.lifecycle !== 'completed'))).toMatchObject({ state: 'succeeded' });
        expect(fixSent).toBe(true);
        expect(captures).toContainEqual(expect.objectContaining({ source: { kind: 'workingTree', area: 'both', baseOid: before } }));
        const rounds = (await h.readReview(reviewId))?.rounds;
        expect(rounds).toEqual([
          expect.objectContaining({ ordinal: 1, state: 'completed', comparisonId: comparison.comparison.id }),
          expect.objectContaining({ ordinal: 2, state: 'completed', comparisonId: expect.any(String) }),
        ]);
        const corrected = await h.executeAction('scm.diffSummary.capture', {
          sessionId: 'origin', cwd, comparisonId: rounds?.[1]?.comparisonId,
        }, ui);
        expect(corrected).toMatchObject({ ok: true, result: { success: true, comparison: {
          source: { kind: 'workingTree', baseOid: before }, endpoints: { before },
          inventory: { files: expect.arrayContaining([expect.objectContaining({ path: 'input.ts' }), expect.objectContaining({ path: 'fix.ts' })]) },
        } } });
      })));
  it.each(['yolo', 'safe-yolo'] as const)('starts the shipped Review the changes Workflow as a person with %s rights', async (callerPermissionMode) => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 } });
    const runId = '16800000-0000-4000-8000-000000000001';
    const start = await h.executeAction('workflow.run.start', {
      runId, source: { kind: 'catalog', workflow: 'builtin:review-and-converge' },
      inputs: { reviewSession: { serverId: 'home', sessionId: 'origin' },
        reviewers: [{ kind: 'engine', engineId: engine }], then: 'report' },
    }, { surface: 'ui', authority: 'present_user', callerPermissionMode,
      serverId: 'home', defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace },
    });
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    const outcome = await h.runRetained(runId);
    expect(outcome, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded' });
    expect(h.store.list().find(row => row.blockId === 'review')).toMatchObject({ lifecycle: 'completed' });
    expect(h.launches.map(({ request }) => [request.intent, request.permissionMode])).toEqual([['review', 'read_only']]);
  });
  it.each([
    { intent: 'review', mode: 'yolo', expected: 'read_only' },
    { intent: 'review', mode: 'safe-yolo', expected: 'read_only' },
    { intent: 'plan', mode: 'yolo', expected: 'read_only', detached: true },
    { intent: 'plan', mode: 'safe-yolo', expected: 'read_only' },
    { intent: 'review', mode: 'yolo', stepMode: 'yolo', expected: 'permission_denied' },
    { intent: 'plan', mode: 'safe-yolo', requestMode: 'workspace_write', expected: 'permission_denied' },
    { intent: 'review', mode: 'yolo', requestMode: 'no_tools', expected: 'no_tools' },
    { intent: 'delegate', mode: 'yolo', expected: 'yolo' },
    { intent: 'delegate', mode: 'safe-yolo', expected: 'workspace_write' },
  ] as const)('admits a Workflow $intent with $mode as $expected ($detached)', async (testCase) => {
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const { intent, mode, expected } = testCase;
    const detached = 'detached' in testCase;
    const nativeDetached = detached || intent === 'review';
    await withAdmittedSessionRun({ directOwner: true, machineRunOwner: nativeDetached, machineId: defaultWorkspace.machineId,
      prepareAccountRoleOverrides: true,
      ...(intent === 'review' ? { runtimePluginIds: ['happier.scm.backend.git'] } : {}),
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false }, read: () => undefined,
      }),
      run: async fixture => {
        const sessionId = nativeDetached ? null : fixture.session.sessionId;
        if (intent === 'review') {
          const file = join(fixture.directory, 'example.ts');
          runGit(fixture.directory, ['init', '-b', 'main']);
          await writeFile(file, 'export const value = 1;\n');
          runGit(fixture.directory, ['add', '--', 'example.ts']);
          runGit(fixture.directory, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
          await writeFile(file, 'export const value = 2;\n');
        }
        const target = { kind: 'agent' as const, identity: fixture.agentIdentity };
        const targetKey = buildBackendTargetKeyV2(target);
        const bridge = fixture.bridge!;
        const native = createExecutionRunRpcActionDeps({ manager: bridge,
          context: { sessionId, cwd: fixture.directory, machineId: defaultWorkspace.machineId, serverId: 'home',
            serverUrl: fixture.serverHttpBaseUrl, runtimeAccountId: fixture.requesterWorkAttributionV1.accountId,
            readPromptCredentials: async () => fixture.credentials },
          isExecutionRunsEnabled: () => true,
          policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
        });
        const admit = vi.fn(native.executionRunStart);
        const accountId = fixture.requesterWorkAttributionV1.accountId;
        const h = harness({ accountId,
          projectDirectory: fixture.directory, requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
          additionalEngine: targetKey, admitNativeRun: admit,
          ...(intent === 'review' ? {
            scmComparison: async input => ScmComparisonCaptureOutputSchema.parse(await runWithScmAccountScope(accountId,
              () => executeScmActionOperation({ actionId: 'scm.diffSummary.capture', input, workingDirectory: fixture.directory,
                registry: createScmBackendRegistry([createGitBackend()]),
                authorizeSession: async id => id === undefined || id === fixture.session.sessionId }))),
          } : {}),
        });
        const actionId = intent === 'review' ? 'review.start'
          : intent === 'plan' ? 'subagents.plan.start' : 'subagents.delegate.start';
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [],
          defaults: { agentTarget: target, permissionMode: mode },
          blocks: [{ kind: 'action', id: 'check', actionId,
            ...('stepMode' in testCase ? { execution: { permissionMode: testCase.stepMode } } : {}),
            input: {
              instructions: literal('Check the workspace'),
              ...(nativeDetached ? { target: literal({ kind: 'detached' }) } : { sessionId: literal(fixture.session.sessionId) }),
              ...(intent === 'review' ? { reviewers: literal([{ kind: 'engine', engineId: targetKey }]) }
                : { backendTargetKeys: literal([targetKey]) }),
              ...('requestMode' in testCase ? { permissionMode: literal(testCase.requestMode) } : {}),
            },
          }],
        });
        const runId = '16800000-0000-4000-8000-000000000002';
        const start = await h.executeAction('workflow.run.start', { runId, source: { kind: 'inline', definition } }, {
          surface: 'ui', authority: 'present_user', callerPermissionMode: mode, serverId: 'home',
          defaultSessionId: fixture.session.sessionId, defaultSessionMachineId: defaultWorkspace.machineId,
          externalActionTarget: { kind: 'machine', machineId: defaultWorkspace.machineId,
            project: { machineId: defaultWorkspace.machineId, directory: fixture.directory } },
        });
        expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
        const outcome = await h.runRetained(runId);
        const attempts = h.store.list().filter(row => row.blockId === 'check');
        expect(admit, JSON.stringify(attempts)).toHaveBeenCalledOnce();
        expect(admit.mock.calls[0]?.[0]).toBe(sessionId);
        const admitted = await admit.mock.results[0]?.value;
        if (expected === 'permission_denied') {
          expect(admitted).toMatchObject({ ok: false, errorCode: 'permission_denied' });
          expect(attempts[0]).toMatchObject({ lifecycle: 'failed', reason: 'permission_denied' });
        } else {
          expect(admitted, JSON.stringify({ admitted, attempts })).toMatchObject({ runId: expect.any(String) });
          const nativeId = admitted && typeof admitted === 'object' && 'runId' in admitted ? String(admitted.runId) : '';
          expect(bridge.get(nativeId)).toMatchObject({ intent, permissionMode: expected });
          expect(outcome, JSON.stringify(attempts)).toMatchObject({ state: 'succeeded' });
        }
      },
    });
  });
  it('executes a newly authored review once without an automatic fix or model completion check', async () => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 } });
    const run = await h.run(builtin('review-and-converge'), { reviewers: [{ kind: 'engine', engineId: engine }] });
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded', finalOutput: { review: expect.anything() } });
    expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(1);
    expect(h.events).not.toContain('check');
    expect(h.events).not.toContain('verify');
    expect(h.commentReads).toEqual([]);
  });
  it('finishes Review changes quietly when the comparison is empty', async () => {
    const snapshot = await accepted(builtin('review-and-converge'), {
      reviewers: [{ kind: 'engine', engineId: engine }], then: 'fix',
    });
    const h = harness({ emptyReviewComparison: true });

    const run = await h.runAccepted(snapshot);
    expect(run).toMatchObject({ state: 'skipped', skippedReason: 'no_work' });
    expect(run).not.toHaveProperty('finalOutput');
    expect(run).not.toHaveProperty('finalResult');
    const review = h.store.list().find(row => row.blockId === 'review');
    expect(review).toMatchObject({ lifecycle: 'skipped', reason: 'no_changes_in_scope' });
    expect(review).not.toHaveProperty('result');
    expect(review?.execution?.kind === 'action' ? review.execution.output : undefined).toBeUndefined();
    expect(h.store.list().find(row => row.blockId === 'review-composition'))
      .toMatchObject({ lifecycle: 'skipped', reason: 'no_work' });

    await expect(h.runAccepted(snapshot)).resolves.toEqual(run);
    expect(h.launches).toEqual([]);
    expect(h.readReviewTransportCounts().creates).toBe(0);
  });
  function authoredEmptyReviewFixture() {
    const { inputs, defaults, blocks } = builtin('review-and-converge');
    const composition = blocks[0];
    const review = composition?.kind === 'if' ? composition.otherwise[0] : undefined;
    if (review?.kind !== 'action') throw new Error('Missing built-in Review action');
    const step = (id: string): WorkflowStep => ({
      kind: 'step', id, document: { text: id, references: [], attachments: [] },
      input: [], result: { kind: 'text' },
      execution: { conversation: { kind: 'origin_session' }, permissionMode: 'read-only' },
    });
    const h = harness({ emptyReviewComparison: true, session: () => 'done' });
    return { h, review, step, inputs, defaults,
      evidence: { reviewers: engineReviewers([engine]), then: 'fix' } };
  }

  it.each([false, true])('runs plugin catalog handlers on their own path (main fails=%s)', async (fail) => {
    const pluginId = 'com.acme.workflows';
    const version = '1.0.0';
    const action = ActionDefinitionV1Schema.parse({
      kindVersion: 1, id: 'com.acme.workflows/actions/record', title: 'Record', description: null, safety: 'safe',
      placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
      inputSchema: { type: 'object', properties: { phase: { type: 'string' } },
        required: ['phase'], additionalProperties: false },
      outputSchema: { type: 'object', additionalProperties: false },
    });
    const record = (phase: string) => ({
      kind: 'action' as const, id: phase, actionId: 'record', input: { phase: { kind: 'literal' as const, value: phase } },
    });
    const document = { text: 'Review the cleanup in read-only mode', references: [], attachments: [] };
    const calls: unknown[] = [];
    const h = harness({
      agentResult: 'Cleanup reviewed',
      readPluginWorkflows: () => [projectWorkflowPluginSourceV1({ pluginId, pluginVersion: version,
        definition: normalizePluginWorkflowContributionV1({ id: 'with-handlers', title: 'With handlers',
          definition: { version: 1, blocks: [record('main')], onRunFailure: [record('failure')],
            alwaysAtEnd: [record('cleanup'), { kind: 'step', id: 'agent-check', document, result: { kind: 'text' },
              execution: { agentTarget, permissionMode: 'read-only', executionTarget: { kind: 'detached_run' },
                conversation: { kind: 'fresh' } } }],
          },
        }, pluginId),
      })],
      contributedActions: [action],
      invokeContributedAction: async ({ action: identity, input }) => {
        calls.push({ identity, input });
        return fail && input && typeof input === 'object' && 'phase' in input && input.phase === 'main'
          ? { ok: false, errorCode: 'record_failed', error: 'Could not record main phase' } : { ok: true, result: {} };
      },
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'read-only', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace },
    } as const;
    const runId = '00000000-0000-4000-8000-000000000bef';
    const start = await h.executeAction('workflow.run.start', {
      runId, source: { kind: 'catalog', workflow: 'plugin:com.acme.workflows/with-handlers', pluginVersion: version },
    }, context);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    const snapshot = h.openRetainedSnapshot(runId);
    const consent = await readWorkflowTriggerActorConsentSteps({ definition: snapshot.authoredDefinition,
      context: { executionTarget: { kind: 'detached_run' } }, project: workspace, placement: { project: workspace },
      triggerId: 'cleanup-trigger', resolveWorkflow: async () => { throw new Error('Unexpected child Workflow'); },
      materializer: { effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => id === action.id ? freezeWorkflowActionContractV1(action) : null,
      } },
    });
    expect(consent.agentSteps).toMatchObject([{ sourceKey: '$root', blockId: 'agent-check', document,
      selection: { agentTarget, permissionMode: 'read-only' }, executionTarget: { kind: 'detached_run' } }]);
    expect(await h.runRetained(runId)).toMatchObject({ state: fail ? 'failed' : 'succeeded' });
    expect(calls).toEqual((fail ? ['main', 'failure', 'cleanup'] : ['main', 'cleanup']).map(phase => ({
      identity: { pluginId, localId: 'record' }, input: { phase },
    })));
    expect(h.store.list().find(row => row.blockId === 'agent-check')).toMatchObject({
      lifecycle: 'completed', result: 'Cleanup reviewed',
    });
  });

  it('passes the previous Run handler result to the next round', async () => {
    const { step } = authoredEmptyReviewFixture();
    const h = harness({ session: (id) => id === 'record-failure'
      ? 'The first failure handler found an empty repository.' : 'Cleanup finished.' });
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, blocks: [{ ...step('check'), result: { kind: 'json', schema: { type: 'object' } } }],
      inputs: [ { name: 'previousRoundContext', valueType: 'json', required: false }],
      onRunFailure: [{ ...step('record-failure'), name: 'Record failure' }],
      alwaysAtEnd: [{ ...step('cleanup'), name: 'Clean up',
        input: [{ kind: 'input', name: 'previousRoundContext' }] }],
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'read-only',
      serverId: 'home', defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace },
    } as const;
    const runId = '00000000-0000-4000-8000-000000000bef';
    const nextRunId = '00000000-0000-4000-8000-000000000bee';
    const start = await h.executeAction('workflow.run.start', {
      runId, source: { kind: 'inline', definition }, inputs: { previousRoundContext: { outcomes: [] } },
    }, context);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    expect(await h.runRetained(runId)).toMatchObject({ state: 'failed', reason: 'invalid_result_contract' });
    expect(h.sessionInputs.map(input => input.stepId)).toEqual(['check', 'record-failure', 'cleanup']);

    const repeat = await h.executeAction('workflow.run.start', {
      runId: nextRunId, source: { kind: 'inline', definition, replay: { runId, intent: 'another_round' } },
    }, context);
    expect(repeat, JSON.stringify(repeat)).toMatchObject({ ok: true, result: { admission: 'created' } });
    await h.store.commitFrontier({ nextBlockOrdinal: 0 });
    expect(await h.runRetained(nextRunId)).toMatchObject({ state: 'failed', reason: 'invalid_result_contract' });
    const [first, second] = h.sessionInputs.filter(input => input.stepId === 'cleanup');
    expect(first?.text).not.toContain('The first failure handler found an empty repository.');
    expect(second?.text).toContain('The first failure handler found an empty repository.');
    expect(h.openRetainedSnapshot(nextRunId).authoredDefinition).toMatchObject({
      onRunFailure: [{ name: 'Record failure' }], alwaysAtEnd: [{ name: 'Clean up' }],
    });
  });

  it.each(['step', 'run', 'successor'] as const)('honors authored %s failure handling after an empty Review', async (owner) => {
    const { h, review, step, inputs, defaults, evidence } = authoredEmptyReviewFixture();
    const handler = step('handle-empty');
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, inputs, defaults,
      blocks: [
        owner === 'step' ? { ...review, onFailure: { then: 'continue', steps: [handler] } } : review,
        ...(owner === 'successor' ? [{ ...handler, runWhen: 'failure' }] : []),
        step('run-tests'),
      ],
      ...(owner === 'run' ? { onRunFailure: [handler] } : {}),
    });

    const run = await h.runAccepted(await accepted(definition, evidence));
    expect(h.store.list().find(row => row.blockId === 'review'))
      .toMatchObject({ lifecycle: 'failed', reason: 'no_changes_in_scope' });
    expect(h.store.list().find(row => row.blockId === handler.id)).toMatchObject({ lifecycle: 'completed' });
    if (owner !== 'run') {
      expect(run).toMatchObject({ state: 'succeeded', completedWithFailures: true });
      expect(h.store.list().find(row => row.blockId === 'run-tests')).toMatchObject({ lifecycle: 'completed' });
    } else {
      expect(run).toMatchObject({ state: 'failed', reason: 'no_changes_in_scope' });
      expect(h.store.list().some(row => row.blockId === 'run-tests')).toBe(false);
    }
  });

  it('explains why an unhandled empty Review ends a sequence with unrun successors', async () => {
    const { h, review, step, inputs, defaults, evidence } = authoredEmptyReviewFixture();
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, inputs, defaults, blocks: [step('setup'), review, step('run-tests')],
    });
    const snapshot = await accepted(definition, evidence);

    const run = await h.runAccepted(snapshot);
    expect(run).toMatchObject({
      state: 'skipped', skippedReason: 'no_work', skippedSummary: 'There are no changes to review.',
    });
    expect(h.store.list().find(row => row.blockId === 'setup')).toMatchObject({ lifecycle: 'completed' });
    expect(h.store.list().find(row => row.blockId === 'review')).toMatchObject({
      lifecycle: 'skipped', reason: 'no_changes_in_scope',
    });
    expect(h.store.list().some(row => row.blockId === 'run-tests')).toBe(false);
    await expect(h.runAccepted(snapshot)).resolves.toEqual(run);
  });

  it.each(['parallel', 'loop'] as const)('keeps processing the other %s member after an empty Review', async (kind) => {
    const { h, review, step, inputs, defaults, evidence } = authoredEmptyReviewFixture();
    const otherMember = step('run-tests');
    const collection = kind === 'parallel'
      ? { kind, id: 'projects', failurePolicy: 'collect_outcomes', maxConcurrent: 1, branches: [
        { id: 'clean', blocks: [review] }, { id: 'other', blocks: [otherMember] },
      ] }
      : { kind, id: 'projects', repetition: { kind: 'items', execution: 'parallel', maxConcurrent: 1,
        failurePolicy: 'collect_outcomes', items: { kind: 'literal', value: ['clean', 'other'] } }, body: [{
        kind: 'if', id: 'project-work', when: { kind: 'compare', operator: 'eq',
          left: { kind: 'item', field: 'value' }, right: { kind: 'literal', value: 'clean' } },
        then: [review], otherwise: [otherMember],
      }] };
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs, defaults, blocks: [collection] });

    const run = await h.runAccepted(await accepted(definition, evidence));
    expect(h.store.list().find(row => row.blockId === 'review'))
      .toMatchObject({ lifecycle: 'failed', reason: 'no_changes_in_scope' });
    expect(h.store.list().find(row => row.blockId === otherMember.id)).toMatchObject({ lifecycle: 'completed' });
    expect(run).toMatchObject({ state: 'succeeded', completedWithFailures: true });
  });

  it('interrupts Review & converge with the reviewer refusal when every leg was denied', async () => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 }, reviewerFailureCode: 'resource_forbidden' });
    const reviewers = [{ kind: 'engine', engineId: engine }];
    const snapshot = await accepted(builtin('review-and-converge'), { reviewers, then: 'fix',
      steps: [{ kind: 'review', reviewers, instructions: 'Find defects' },
        { kind: 'verify', reviewers, instructions: 'Verify persisted findings' }] });

    const run = await h.runAccepted(snapshot);
    const launchedReviewers = h.launches.filter(({ request }) => request.intent === 'review');
    expect(launchedReviewers).toHaveLength(2);
    const reviewRound = ReviewRoundBindingV1Schema.parse(
      (launchedReviewers[0]?.request.intentInput as { reviewRound?: unknown }).reviewRound);
    expect(h.readReviewMetadata(reviewRound.reviewId)?.state).toBe('failed');
    expect((await h.readReview(reviewRound.reviewId))?.rounds[0]?.reviewerOutcomes).toMatchObject([
      { reason: { errorCode: 'resource_forbidden' } }, { reason: { errorCode: 'resource_forbidden' } },
    ]);
    await expect(h.executeAction('review.get', { reviewId: reviewRound.reviewId }, { surface: 'ui', serverId: 'home' }))
      .resolves.toMatchObject({ ok: true, result: { review: { state: 'failed', counts: { total: 0 } } } });
    expect(run).toMatchObject({ state: 'interrupted', reason: 'resource_forbidden' });
    expect(h.store.list().find(row => row.blockId === 'settle')).toMatchObject({ lifecycle: 'failed', reason: 'resource_forbidden' });
    expect(h.store.list().some(row => row.blockId === 'fix')).toBe(false);
  });
  it.each([
    { code: 'agent_isolation_unavailable', fixtures: { reviewerStartRefusal: 'agent_isolation_unavailable' } },
    { code: 'ACP_CATALOG_UNAVAILABLE', fixtures: { reviewCatalogRefusal: true } },
  ] as const)('settles a Review Workflow when every reviewer start is refused with $code', async ({ code, fixtures }) => {
    const h = harness({ ...fixtures, reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewers = [{ kind: 'engine', engineId: engine }];
    const snapshot = await accepted(builtin('review-and-converge'), { reviewers, then: 'fix',
      steps: [{ kind: 'review', reviewers, instructions: 'Find defects' },
        { kind: 'verify', reviewers, instructions: 'Verify persisted findings' }] });

    const run = await h.runAccepted(snapshot);
    const prepared = h.store.list().find(row => row.blockId === 'prepare')?.result as { reviewRound?: unknown } | undefined;
    const reviewRound = ReviewRoundBindingV1Schema.parse(prepared?.reviewRound);
    expect((await h.readReview(reviewRound.reviewId))?.rounds[0]).toMatchObject({ state: 'failed', reviewerOutcomes: [
      { reason: { run: 'launch_failed', errorCode: code } }, { reason: { run: 'launch_failed', errorCode: code } },
    ] });
    expect(run).toMatchObject({ state: 'interrupted', reason: code });
    expect(h.readReviewMetadata(reviewRound.reviewId)?.state).toBe('failed');
    expect(h.store.list().some(row => row.blockId === 'fix')).toBe(false);
  });
  it('retains the withheld Settings refusal through two detached Review leaves and settlement', async () => {
    const code = 'requester_account_material_unavailable';
    const failureCause = { phase: 'requester.settings', errorClass: 'Error', errorCode: code,
      httpStatus: null, nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } as const;
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 }, detachedReviewerStartFailure: {
      ok: false, errorCode: code, error: code, effectAttempted: false, failureCause,
      details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
    } });
    const snapshot = await accepted(builtin('review-and-converge'), { reviewers: [
      { kind: 'engine', engineId: engine }, { kind: 'engine', engineId: otherEngine },
    ] });

    const run = await h.runAccepted(snapshot);
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'interrupted', reason: code });
    expect(h.store.list().find(row => row.blockId === 'settle')).toMatchObject({ lifecycle: 'failed',
      reason: code, failureCause });
    const prepared = h.store.list().find(row => row.blockId === 'prepare')?.result as { reviewRound?: unknown } | undefined;
    const round = ReviewRoundBindingV1Schema.parse(prepared?.reviewRound);
    const saved = await h.readReview(round.reviewId);
    expect(saved?.rounds[0]).toMatchObject({ state: 'failed', reviewerOutcomes: [
      { reason: { run: 'launch_failed', errorCode: code, failureCause } },
      { reason: { run: 'launch_failed', errorCode: code, failureCause } },
    ] });
  });

  it('READY311 interrupts before Fix when the acknowledged reviewer never executed', async () => {
    const h = harness({ reviewerProvisioningRefusal: 'retained', reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewers = [{ kind: 'engine', engineId: engine }];
    const snapshot = await accepted(builtin('review-and-converge'), { reviewers, then: 'fix' });
    const run = await h.runAccepted(snapshot);
    const prepared = h.store.list().find(row => row.blockId === 'prepare')?.result as { reviewRound?: unknown } | undefined;
    const reviewRound = ReviewRoundBindingV1Schema.parse(prepared?.reviewRound);
    expect((await h.readReview(reviewRound.reviewId))?.rounds[0]).toMatchObject({ state: 'failed', reviewerOutcomes: [
      { reason: { errorCode: 'connected_service_run_materialization_blocked' } },
    ] });
    expect(h.store.list().find(row => row.blockId === 'fix')).toBeUndefined();
    expect(run).toMatchObject({ state: 'interrupted', reason: 'connected_service_run_materialization_blocked' });
  });
  it('READY311 skips Fix for a complete review with zero findings', async () => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 } });
    const snapshot = await accepted(builtin('review-and-converge'), { reviewers: [{ kind: 'engine', engineId: engine }], then: 'fix' });
    const run = await h.runAccepted(snapshot);
    expect(h.store.list().find(row => row.blockId === 'fix')).toMatchObject({ lifecycle: 'skipped' });
    expect(run).toMatchObject({ state: 'succeeded', finalOutput: { review: { review: { state: 'completed', counts: { total: 0 } } } } });
  });
  it.each([
    { paths: ['src/api.ts'], url: 'https://ledger.example.test', skip: /no UI files/i },
    { paths: ['src/App.vue'], url: 'https://ledger.example.test', skip: undefined },
    { paths: ['src/api.ts', 'src/App.vue'], url: 'https://ledger.example.test', skip: undefined, signInMissing: true },
    { paths: ['src/App.vue'], url: undefined, skip: /no app address/i },
  ])('settles the habit after capturing $paths with address $url', async ({ paths, url, skip, signInMissing }) => {
    const prompts: string[] = [];
    const startCommand = 'pnpm dev --port 5173';
    const keyValue = 'fixture-ledger-key-that-must-be-masked';
    onTestFinished(registerTranscriptSecret(keyValue));
    const tester = { kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: workspace.machineId },
      directory: { kind: 'path', path: workspace.directory }, agentTarget, permissionMode: 'yolo' } };
    const h = harness({
      reviewCounts: { total: 0, needsDecision: 0 },
      scmComparison: async capture => {
        const source = capture.source!;
        expect(source).toMatchObject({ kind: 'turnCheckpoint', sessionId: 'origin', turnId: 'turn-j5' });
        const id = 'c'.repeat(64);
        return ScmComparisonCaptureOutputSchema.parse({ success: true, comparison: { id, source,
          repository: { rootPath: capture.cwd }, endpoints: {}, inventory: { state: 'complete', reasons: [],
            files: paths.map(path => ({ path, changeKind: 'modified', binary: false, generated: false, lockfile: false,
              evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] })) } },
          metadata: { source, sourceKey: id } });
      },
      freshSessionId: 'habit-tester',
      sessionInputEnqueue: async request => {
        prompts.push(request.text);
        return { status: 'accepted', localId: 'habit-tester-input' };
      },
      readTryItView: async () => ({ recordings: [], actions: [] }),
      session: id => {
        expect(id).toBe('step-2-reviewer-1');
        return { reviewOutcome: 'complete', summary: 'Tried the change', findings: [], questions: [], assumptions: [],
          tryIt: { scenarios: [{ scenarioId: 'app', title: 'App', steps: [
            { stepId: 'open', title: 'Open the app', targetId: 'laptop', requestIds: [],
              ...(signInMissing ? { verdict: 'could_not_do', reason: 'No usable sign-in' } : { verdict: 'passed' }) },
          ] }], notCovered: [], ...(!signInMissing ? {
            howToTry: `Started with ${startCommand}. Signed in with LEDGER_TEST_PASSWORD. Used key ${keyValue}.`,
          } : {}) } };
      },
    });
    const definition = reviewComposition.bindReviewWorkflowTurnScopeV1(builtin('review-and-converge'),
      { sessionId: 'origin', turnId: 'turn-j5' });
    const run = await h.runAccepted(await accepted(definition, {
      reviewers: [{ kind: 'engine', engineId: engine }], testers: [tester],
      tryIt: { ...(url ? { app: { url } } : {}), targets: [{ targetId: 'laptop', kind: 'browser' }] },
    }));
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded' });
    const prepared = h.store.list().find(row => row.blockId === 'prepare')?.result as { reviewRound?: unknown } | undefined;
    const binding = ReviewRoundBindingV1Schema.parse(prepared?.reviewRound);
    const round = (await h.readReview(binding.reviewId))?.rounds[0];
    const reviewerIds = skip ? ['step-1-reviewer-1'] : ['step-1-reviewer-1', 'step-2-reviewer-1'];
    expect(round).toMatchObject({ state: 'completed', reviewerIds });
    expect(round?.reviewerOutcomes?.map(outcome => outcome.reviewerId).sort()).toEqual(reviewerIds);
    expect(prompts).toHaveLength(skip ? 0 : 1);
    if (skip) {
      expect(prepared).toMatchObject({ skippedReviewers: { 'step-2-reviewer-1': true } });
      expect(round?.summary).toMatch(skip);
    } else {
      expect(prompts[0]).toContain(url);
      expect(prompts[0]).toMatch(/nobody is waiting/i);
      const outcome = round?.reviewerOutcomes?.find(item => item.reviewerId === 'step-2-reviewer-1');
      if (signInMissing) {
        expect(outcome?.tryIt).not.toHaveProperty('howToTry');
      } else {
        expect(outcome?.tryIt?.howToTry).toEqual(
          `Started with ${startCommand}. Signed in with LEDGER_TEST_PASSWORD. Used key ${TRANSCRIPT_SECRET_REDACTED}.`,
        );
        expect(JSON.stringify(outcome?.tryIt)).not.toContain(keyValue);
      }
      expect(outcome?.tryIt?.steps).toMatchObject(signInMissing
        ? [{ verdict: 'could_not_do', reason: 'No usable sign-in' }]
        : [{ verdict: 'passed' }]);
    }
  });

  it('finishes one authored Review pass without reading the Review aggregate or paging findings', async () => {
    const h = harness({ reviewCounts: { total: 51, needsDecision: 1 } });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine }], instructions: 'Review once' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    await expect(h.run(composed.definition, composed.inputs)).resolves.toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect((await h.readReview(binding.reviewId))?.rounds[0]?.state).toBe('completed');
    expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(1);
    expect(h.events).toEqual(['review']);
    expect(h.launches[0]?.request.instructions).toContain('"reviewId":"review"');
    expect(h.aggregateReads).toEqual([]);
    expect(h.commentReads).toEqual([]);
  });
  it('binds each Review question target to its own detached reviewer and settles both reviewers', async () => {
    const requestStores = new Map<string, object>();
    const h = harness({ createReviewPermissionRequestStore: key => {
      const target = {};
      requestStores.set(key, target);
      return target;
    } });
    const reviewInput = ReviewStartInputSchema.parse({ target: { kind: 'detached' }, instructions: 'Review once',
      reviewers: [engine, otherEngine].map(engineId => ({ kind: 'engine', engineId })) });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    await expect(h.run(composed.definition, composed.inputs, false)).resolves.toMatchObject({ state: 'succeeded', finalOutput: binding });

    const reviewerIds = ['step-1-reviewer-1', 'step-1-reviewer-2'];
    const questionTargets = reviewerIds.map(reviewerId => {
      const invocation = h.store.list().find(row => row.blockId === reviewerId && row.execution?.kind === 'action');
      if (!invocation || invocation.execution?.kind !== 'action') throw new Error(`Missing reviewer invocation ${reviewerId}`);
      const { sessionId, request, options } = h.launches.find(({ request }) =>
        (request.intentInput as { reviewReviewerId?: string } | undefined)?.reviewReviewerId === reviewerId)!;
      expect(sessionId).toBeNull();
      expect(request.localInputId).toBe(invocation.execution.localInputId);
      expect(options?.permissionRequestStore).toBe(requestStores.get(invocation.key));
      return options?.permissionRequestStore;
    });
    expect(new Set(questionTargets).size).toBe(2);
    expect((await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes).toMatchObject(
      reviewerIds.map(reviewerId => ({ reviewerId, outcome: 'completed' })));
  });
  it.each([[engine], [engine, otherEngine], [engine, otherEngine, engine]].map(engineIds => ({ engineIds })))(
    'shares passive Machine reads across generated Review leaves ($engineIds)',
    async ({ engineIds }) => {
      const receiver = new RpcHandlerManager({ scopePrefix: workspace.machineId, encryptionMode: 'plain', logger: () => {} });
      registerCapabilitiesHandlers(receiver);
      const full = await receiver.invokeLocal(RPC_METHODS.CAPABILITIES_DESCRIBE, {}) as CapabilitiesDescribeResponse;
      expect(full.capabilities.some(({ id }) => id !== 'tool.executionRuns')).toBe(true);
      const descriptions: CapabilitiesDescribeResponse[] = [];
      const invoke = vi.fn(async (...args: Parameters<RpcHandlerManager['invokeLocal']>) => {
        const response = await receiver.invokeLocal(...args);
        if (args[0] === RPC_METHODS.CAPABILITIES_DESCRIBE) descriptions.push(response as CapabilitiesDescribeResponse);
        return response;
      });
      const caller = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'cli-global', mode: 'plain',
        ctx: null, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test',
        machineActionDirectTargetTransport: { machineId: workspace.machineId, invoke } });
      const h = harness({ reviewCounts: { total: 0, needsDecision: 0 }, readExecutionProtocol: caller.executionRunCheckProtocolV2 });
      const input = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review once',
        reviewers: engineReviewers(engineIds) });
      const binding = await h.admitReview(input);
      const composed = reviewComposition.buildReviewStepsWorkflowV1(input, binding);
      const result = await h.run(composed.definition, composed.inputs);
      const described = invoke.mock.calls.filter(([method]) => method === RPC_METHODS.CAPABILITIES_DESCRIBE);
      const unrelatedDescriptors = descriptions.flatMap(response => response.capabilities)
        .filter(({ id }) => id !== 'tool.executionRuns').length;
      console.info('[review-machine-describe-projection-cost]', JSON.stringify({
        reviewers: engineIds.length, inventoryReads: h.reviewInventoryReads.length, describes: descriptions.length, unrelatedDescriptors,
        serializedResponseBytes: descriptions.reduce((bytes, response) => bytes + Buffer.byteLength(JSON.stringify(response)), 0),
      }));
      expect(result).toMatchObject({
        state: 'succeeded', finalOutput: { reviewId: binding.reviewId, roundOrdinal: binding.roundOrdinal },
      });
      expect((await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes?.map(outcome => outcome.reviewerId).sort())
        .toEqual(reviewReviewerIdsForStartV1(input).slice().sort());
      expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(engineIds.length);
      expect(described).toHaveLength(invoke.mock.calls.length);
      expect(h.reviewInventoryReads).toHaveLength(new Set(engineIds).size);
      expect({
        queriedEngines: h.reviewInventoryReads.flatMap(read => read.engineIds ?? []).sort(),
        describedCapabilities: descriptions.map(response => response.capabilities),
      }).toEqual({
        queriedEngines: [...new Set(engineIds)].sort(),
        describedCapabilities: [full.capabilities.filter(({ id }) => id === 'tool.executionRuns')],
      });
    });

  it('keeps a Workflow reviewer failed while exposing the finding saved before it failed', async () => {
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'finding-before-exit', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64), workspace: { machineId: workspace.machineId, path: workspace.directory },
      body: 'Validate input', bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'finding-before-exit', transitions: [],
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'open', serverRevision: 3, createdAt: 1, updatedAt: 1 });
    const h = harness({ comments: () => [comment], reviewCounts: { total: 1, needsDecision: 1 },
      reviewerFailureCode: 'native_review_failed' });
    const input = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review once',
      reviewers: [{ kind: 'engine', engineId: engine }] });
    const binding = await h.admitReview(input);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(input, binding);
    const run = await h.runAccepted(await accepted(composed.definition, composed.inputs));
    expect(run).toMatchObject({ state: 'failed', reason: 'native_review_failed' });
    expect(h.store.list().find(row => row.blockId === 'step-1-reviewer-1')?.result).toMatchObject({
      perEngineOutcome: [{ outcome: 'failed', errorCode: 'native_review_failed' }],
    });
    expect(h.store.list().find(row => row.blockId === 'settle')).toMatchObject({
      lifecycle: 'failed', reason: 'native_review_failed',
    });
    expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state: 'failed', reviewerOutcomes: [
      { reviewerId: 'step-1-reviewer-1', outcome: 'failed', reason: { errorCode: 'native_review_failed' } },
    ] });
    await expect(h.executeAction('review.get', { reviewId: binding.reviewId }, { surface: 'ui', serverId: 'home' }))
      .resolves.toMatchObject({ ok: true, result: { review: { state: 'failed', counts: { total: 1 } } } });
  });

  it('retries only the selected reviewer in a new round of the same Review', async () => {
    const h = harness({ workDepthLimit: 1, reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewInput = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review once.', reviewers: [
      { kind: 'engine', engineId: engine, connectedServices: null }, { kind: 'engine', engineId: otherEngine, connectedServices: null }] });
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, await h.admitReview(reviewInput));
    const snapshot = await accepted(composed.definition, { ...composed.inputs, previousRoundContext: { runId: 'partial-run',
      state: 'succeeded', outcomes: [], costConsent: false, reviewerIds: ['step-1-reviewer-2'] } }, true, false, {
      admission: { kind: 'agent', admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        readWorkflowRunLeafStartRequestV1(leaf), {
          caller: { kind: 'originless', runId: 'author', runDepth: 0 }, baseline: { machineId: workspace.machineId, directory: workspace.directory },
          ledSubtreeSessionIds: [], roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
          callerPermissionCeiling: 'read-only', workDepthLimit: 1,
        }) },
    });
    await h.runAccepted(snapshot, true, 'retry-selected-reviewer');
    expect(h.reviewInventoryReads.map(read => read.engineIds)).toEqual([[otherEngine]]);
    const leaves = h.store.list().filter(row => row.blockId.startsWith('step-1-reviewer-'));
    expect(leaves.map(row => [row.blockId, row.lifecycle === 'skipped'])).toEqual(expect.arrayContaining([
      ['step-1-reviewer-1', true], ['step-1-reviewer-2', false]]));
    expect(leaves.find(row => row.blockId === 'step-1-reviewer-1')?.reason).toBe('condition_false');
    expect((await h.readReview('review'))?.rounds.map(round => [round.ordinal, round.reviewerIds])).toEqual([
      [1, ['step-1-reviewer-1', 'step-1-reviewer-2']], [2, ['step-1-reviewer-2']]]);
    expect((await h.readReview('review'))?.rounds[1]?.runs).toContainEqual({ kind: 'workflow', runId: 'retry-selected-reviewer' });
  });
  it.each([
    { state: 'completed', fixtures: {} },
    { state: 'failed', fixtures: { reviewerFailureCode: 'native_review_failed' } },
    { state: 'partial', fixtures: { reviewPartial: true } },
  ])('keeps empty authored Review findings distinct from $state execution coverage ($fixtures)', async ({ state, fixtures }) => {
    const h = harness({ ...fixtures, reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine }], instructions: 'Review once' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = await h.runAccepted(await accepted(composed.definition, composed.inputs));
    if (state === 'failed') {
      expect(run).toMatchObject({ state: 'failed', reason: 'native_review_failed' });
      expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state });
      expect(h.aggregateReads).toEqual([]);
    } else {
      expect(run).toMatchObject({ state: 'succeeded', finalOutput: binding });
      expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state });
      expect(h.aggregateReads).toEqual([]);
    }
    expect(h.commentReads).toEqual([]);
    expect(h.events).not.toContain('check');
    expect(h.events).not.toContain('verify');
  });
  it.each([false, true])('retains a direct Review reviewer launch refusal (another reviewer succeeds: %s)', async anotherReviewer => {
    const refusedAgentId = agentTarget.identity.localId;
    const h = harness({ reviewLaunchFailureAgentId: refusedAgentId, reviewCounts: { total: 0, needsDecision: 0 } });
    const engines = anotherReviewer ? [otherEngine, engine] : [engine];
    const reviewInput = ReviewStartInputSchema.parse({
      reviewers: engines.map(engineId => ({ kind: 'engine', engineId })), instructions: 'Review once',
    });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const snapshot = await accepted(composed.definition, composed.inputs);
    expect(await h.runAccepted(snapshot)).toMatchObject(anotherReviewer ? { state: 'succeeded', finalOutput: binding }
      : { state: 'failed', reason: 'execution_run_target_unavailable' });
    const round = (await h.readReview(binding.reviewId))?.rounds[0];
    expect(round?.state).toBe(anotherReviewer ? 'partial' : 'failed');
    expect(round?.reviewerOutcomes).toHaveLength(engines.length);
    for (const [index, engineId] of engines.entries()) {
      const isRefusedAgent = areSameAgentRoutingIdentity(readBackendTargetRefV2(engineId).backendId, refusedAgentId);
      const receipt = round?.reviewerOutcomes?.find(outcome => outcome.reviewerId === reviewReviewerIdForSelectionV1(index));
      expect(receipt).toMatchObject(isRefusedAgent
        ? { reason: { run: 'launch_failed', errorCode: 'execution_run_target_unavailable' } }
        : { outcome: 'completed' });
    }
  });
  it.each(['both reviewers', 'one reviewer', 'a failed walkthrough'] as const)('walks once through the findings of %s', async mode => {
    const requests: ReviewWalkthroughRequest[] = [];
    const h = harness({ reviewCounts: { total: 2, needsDecision: 2 },
      ...(mode === 'one reviewer' ? { reviewLaunchFailureAgentId: agentTarget.identity.localId } : {}),
      startWalkthrough: request => {
        requests.push(request);
        // Nobody walks through a Review whose reviewers haven't all finished.
        expect(h.launches.filter(launch => launch.request.intent === 'review')).toHaveLength(mode === 'one reviewer' ? 1 : 2);
        if (mode === 'a failed walkthrough') return { ok: false, errorCode: 'review_narrator_required', error: 'review_narrator_required', effectAttempted: false };
        return { ok: true, result: { runId: 'narrator', mode: 'seeded_narrator', state: 'collecting', comparisonId: request.comparisonId } };
      } });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [otherEngine, engine].map(engineId => ({ kind: 'engine', engineId })),
      instructions: 'Review once', source: { kind: 'workingTree' }, comparisonId: 'c'.repeat(64), outputs: ['walkthrough'],
      narrator: { engineId: engine } });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = await h.runAccepted(await accepted(composed.definition, composed.inputs));
    expect(run).toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect(requests.map(request => ({ ...request, reviewRunIds: request.reviewRunIds?.toSorted() })))
      .toEqual([{ comparisonId: 'c'.repeat(64), narrator: { engineId: engine },
        reviewRunIds: mode === 'one reviewer' ? ['native-0'] : ['native-0', 'native-1'] }]);
    expect((await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes?.map(outcome => outcome.outcome))
      .toEqual(mode === 'one reviewer' ? expect.arrayContaining(['completed', 'failed']) : ['completed', 'completed']);
  });
  it('keeps authored Review and verification engines read-only despite a broader launch preference', async () => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewers = [{ kind: 'engine' as const, engineId: engine }];
    const reviewInput = ReviewStartInputSchema.parse({ reviewers, instructions: 'Review once', permissionMode: 'full_access',
      steps: [{ kind: 'review', reviewers, instructions: 'Find defects' },
        { kind: 'verify', reviewers, instructions: 'Verify persisted findings' }] });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const outcome = await h.run(composed.definition, composed.inputs).catch((error: unknown) => error);
    expect(h.launches[0]?.request.permissionMode).toBe('read_only');
    expect(outcome).toMatchObject({ state: 'succeeded', finalOutput: { reviewId: binding.reviewId, roundOrdinal: binding.roundOrdinal } });
    expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state: 'completed' });
    expect(h.launches.filter(({ request }) => request.intent === 'review').map(({ request }) => request.permissionMode))
      .toEqual(['read_only', 'read_only']);
    expect(h.aggregateReads).toEqual([binding.reviewId]);
    expect(h.commentReads).toEqual([]);
  });
  it.each([
    { name: 'plain guest', mode: 'plain' as const, custodian: 'installed-account', approvalProfileId: undefined },
    { name: 'encrypted owner', mode: 'e2ee' as const, custodian: 'team-reviewer', approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
    { name: 'encrypted guest', mode: 'e2ee' as const, custodian: 'installed-account', approvalProfileId: undefined },
  ])('reopens both Team verifier Run verdicts and applies the finding only after the person accepts it ($name)', ({ mode, custodian, approvalProfileId }) =>
    withConfiguredDaemonTestHome({ prefix: 'team-review-verifier-', machineId: 'machine' }, async ({ homeDir }) => {
      const requester = mode === 'e2ee' && custodian === 'installed-account' ? 'encrypted-guest' : 'team-reviewer';
      const workflowRunId = '00000000-0000-4000-8000-000000000a11';
      const { installationId } = await readOrCreateInstallationIdentity();
      const machineAdmission = { actorAccountId: requester, custodianAccountId: custodian,
        machineId: 'machine', installationId, role: 'manage' as const, encryptionMode: mode };
      const findingIds = ['finding', 'another-finding', 'third-finding'];
      const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
      const screenshotWriter = createSessionMediaScreenshotWriter({
        workingDirectory: homeDir,
        pathAllowanceRegistry: createTransferPathAllowanceRegistry(),
        resolveTarget: () => ({ sessionId: 'checker-session', messageLocalId: 'ledger-reload' }),
      });
      const captured = await screenshotWriter.write({
        browserSessionId: 'checker-session', viewId: 'ledger', navigationGeneration: 1, pngBase64,
      });
      if (!captured.ok) throw new Error('Expected the checker screenshot to persist');
      const tried = { kind: 'tried', evidence: { kind: 'test', testResultRef: 'ledger-reload', status: 'failed',
        summary: 'Reloaded the filtered Ledger view.', expected: 'The saved Open filter stays active.',
        observed: 'All invoice statuses appeared.', picture: captured.media } };
      const defaultActions = ActionsSettingsV1Schema.parse({ v: 1 });
      const tokenFor = (id: string) => `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`;
      const secret = new Uint8Array(32).fill(19);
      const requesterCredentials: StoredCredentials = { token: tokenFor(requester), encryption: mode === 'e2ee' ? { type: 'legacy', secret } : null };
      const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials: requesterCredentials, mode });
      const encode = (value: unknown) => resource.mode === 'e2ee'
        ? encodeBase64(encryptWithDataKey(value, resource.dataKey))
        : encodePlainArtifactStoredContent(value);
      const executorFor = () => {
        return createCliActionExecutor({ token: requesterCredentials.token, credentials: requesterCredentials, sessionId: '', mode, ctx: null,
          serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', pluginActionExecutionOwner: 'current_process',
          actionsSettingsProvider: { getActionsSettings: () => defaultActions } });
      };
      const installedCredentials = custodian === requester ? requesterCredentials : { token: tokenFor(custodian), encryption: null };
      const installedExecutor = createCliActionExecutorFromCredentials({
        credentials: installedCredentials, readCredentials: async () => installedCredentials,
        serverId: 'home', serverIdentityId: 'srv_home', serverApiUrl: 'https://home.example.test',
        machineId: 'machine', pluginActionExecutionOwner: 'current_process',
      });
      const workspaceFile = join(homeDir, 'review.ts');
      await writeFile(workspaceFile, 'const reviewed = true;');
      const findings = new Map<string, StoredReviewCommentV1>();
      const proposedFindings = new Map<string, StoredReviewCommentV1['structural']>();
      let reviewId: string | undefined;
      const unexpectedWrites: string[] = [];
      let admittedVerifierWorkflowRunId: string | undefined;
      let nativeFailure: unknown;
      const verifierRunIds: string[] = [];
      const signedActors: unknown[] = [];
      const firstVerdict = Promise.withResolvers<void>();
      const authorize = (header: unknown) => expect(header).toBe(`Bearer ${tokenFor(requester)}`);
      const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        authorize(config?.headers?.Authorization);
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: requester } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
          mode, version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (url.endsWith('/v2/account/settings')) {
          const settings = AccountSettingsSchema.parse({ actionsSettingsV1: defaultActions });
          return { status: 200, data: { version: 1, content: mode === 'plain' ? { t: 'plain', v: settings }
            : { t: 'encrypted', c: encodeBase64(encryptLegacy(settings, secret)) } } };
        }
        if (approvalProfileId && url.endsWith(`/v1/artifacts/${encodeURIComponent(approvalProfileId)}`)) {
          return { status: 404, data: { error: 'Artifact not found' } };
        }
        if (reviewId && url.endsWith(`/v1/artifacts/${reviewId}`)) {
          const review = await h.readReview(reviewId);
          expect(review?.reviewId).toBe(reviewId);
          return { status: 200, data: { id: reviewId, ownerAccountId: requester, access: 'owner', publicAudience: 'none',
            encryptionMode: mode, dataEncryptionKey: resource.mode === 'e2ee' ? resource.dataEncryptionKey : ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: 1, bodyVersion: 1,
            header: encode({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: review!.title }),
            body: encode({ body: JSON.stringify({ v: 1, rounds: review!.rounds }) }),
            seq: 1, createdAt: 1, updatedAt: 1 } };
        }
        expect(url).toBe('https://home.example.test/v1/reviews/comments');
        return { status: 200, data: { items: [...findings.values()], cursor: null } };
      });
      const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        authorize(config?.headers?.Authorization);
        const path = new URL(url).pathname;
        const signedHeader = config?.headers?.[REVIEW_COMMENT_PRINCIPAL_HEADER_V1];
        const principal = signedHeader ? ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(
          Buffer.from(String(signedHeader), 'base64url').toString('utf8'),
        )) : undefined;
        if (principal) {
          expect(principal).toMatchObject({ actor: { kind: 'workflow', runId: admittedVerifierWorkflowRunId },
            proof: { machineId: 'machine', installationId, method: 'POST', path } });
          if (path.endsWith('/prepare')) signedActors.push(principal.actor);
        }
        const actor = principal?.actor ?? { kind: 'user' as const, userId: requester };
        if (path === '/v1/reviews/comments/mutations/prepare') {
          const request = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
          if (request.mutation.actionId !== 'reviews.comments.setDisposition' && request.mutation.actionId !== 'reviews.comments.transition') {
            throw new Error('Unexpected Review Comment mutation preparation');
          }
          expect(JSON.stringify(request)).not.toMatch(/(?:confirm|dismiss) evidence for/);
          const { structural, sensitiveEnvelope } = findings.get(request.mutation.input.commentId)!;
          expect(request.mutation).toMatchObject({
            actionId: principal ? 'reviews.comments.setDisposition' : 'reviews.comments.transition',
            input: { reviewId: structural.reviewId, expectedServerRevision: structural.serverRevision },
          });
          const { records, failed } = deriveReviewCommentStructuralMutationV1({ mutation: request.mutation, accountId: requester,
            actor, current: [structural], runtime: { now: () => structural.serverRevision + 1, createId: (prefix) => `${prefix}-1` } });
          const previous = { structural, source: { v: 1, layout: 'canonical_v1', envelope: sensitiveEnvelope } };
          const receipt = `receipt-${structural.id}-${structural.serverRevision}`;
          if (records[0]) proposedFindings.set(receipt, records[0].structural);
          return { status: 200, data: { v: 1, request, receipt,
            records: records.map(record => ({ ...record, previous })), replayed: false, failed } };
        }
        if (path !== '/v1/reviews/comments/mutations/commit') {
          unexpectedWrites.push(path);
          throw new Error(`Unexpected Home write during Double-check: ${path}`);
        }
        const { receipt, records } = ReviewCommentCommitMutationRequestV1Schema.parse(body);
        const structural = proposedFindings.get(receipt);
        expect(structural?.id).toBe(records[0]?.commentId);
        const sensitiveEnvelope = records[0]!.sensitiveEnvelope;
        expect(sensitiveEnvelope.t).toBe(mode === 'e2ee' ? 'encrypted' : 'plain');
        if (mode === 'e2ee') expect(JSON.stringify(body)).not.toMatch(/(?:confirm|dismiss) evidence for/);
        const finding = { v: 1 as const, structural: structural!, sensitiveEnvelope };
        findings.set(finding.structural.id, finding);
        return { status: 200, data: { v: 1, comments: [finding], replayed: false, failed: [] } };
      });
      onTestFinished(() => { get.mockRestore(); post.mockRestore(); });

      const h = harness({ machineAdmission, reviewCounts: { total: findingIds.length, needsDecision: findingIds.length },
        observeNativeStart: (_sessionId, request, options, runId) => (async () => {
          if (request.intent !== 'review') return;
          const operand = request.intentInput as { reviewRound: unknown; reviewReviewerId: string };
          const binding = ReviewRoundBindingV1Schema.parse(operand.reviewRound);
          reviewId = binding.reviewId;
          const review = await h.readReview(binding.reviewId);
          admittedVerifierWorkflowRunId = review?.rounds[0]?.runs.find(run => run.kind === 'workflow')?.runId;
          expect(admittedVerifierWorkflowRunId).toBeTruthy();
          if (operand.reviewReviewerId === 'step-1-reviewer-1') {
            findingIds.forEach((id, index) => {
              const comment = ReviewCommentV1Schema.parse({ v: 1, id, accountId: requester, reviewId: binding.reviewId,
                findingId: id, findingIdentity: String(index + 1).repeat(64), body: `Potential defect ${index + 1}`, bodyVersion: 1, edits: [],
                anchor: { kind: 'file', filePath: `file-${index + 1}.ts` }, snapshot: { kind: 'none', capturedAt: 1 },
                author: { kind: 'workflow', runId: workflowRunId }, state: 'open', flags: {}, dispositions: {},
                threadId: id, transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 });
              const { structural, sensitive } = splitReviewCommentV1(comment);
              const plainEnvelope = sealReviewCommentSensitiveEnvelopeV1({ structural, sensitive, mode: 'plain' });
              if (plainEnvelope.t !== 'plain') throw new Error('Expected logical finding content');
              findings.set(id, { v: 1, structural, sensitiveEnvelope: mode === 'e2ee'
                ? { t: 'encrypted', c: encode(plainEnvelope.v) } : plainEnvelope });
            });
            return;
          }
          const first = operand.reviewReviewerId === 'step-2-reviewer-1';
          verifierRunIds[first ? 0 : 1] = runId;
          // The second verifier reads the first verifier's committed revision, exactly
          // as an agent retrying a concurrent finding update must do.
          if (!first) await firstVerdict.promise;
          expect(request.permissionMode).toBe('read_only');
          const permissionHandler = createExecutionRunPermissionHandler({ permissionMode: 'read_only', backendId: 'codex',
            reviewVerification: options?.reviewVerification });
          const write = await permissionHandler.handleToolCall('workspace-write', 'Write', { file_path: workspaceFile },
            { origin: 'host_acp_fs_write' });
          if (write?.decision === 'approved') await writeFile(workspaceFile, 'Unexpected workspace change');
          expect(write).toMatchObject({ decision: 'denied' });
          const context = options?.runtimeAccountContext;
          expect(context?.machineAdmission).toEqual(machineAdmission);
          if (!context?.machineAdmission || !context.verifyMachineAdmissionCurrent) throw new Error('Requester admission is missing');
          bindApiSessionSocketMock(socket.io, createApiSessionSocketStub());
          const attribution = { accountId: requester, serverId: 'home', machineId: 'machine', installationId };
          // The guest's Workflow start brings the one Review's key with its Run key.
          const launchCredentials = custodian !== requester && resource.mode === 'e2ee'
            ? bindHeldWorkflowRun({ token: tokenFor(requester), encryption: null }, { runId: workflowRunId, birth: {
              runDataKey: encodeBase64(new Uint8Array(32).fill(20)), dataEncryptionKey: 'wrapped-workflow-key',
              launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 4, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
              reviewKey: { discussionId: binding.reviewId, reviewDataKey: encodeBase64(resource.dataKey), dataEncryptionKey: resource.dataEncryptionKey },
            } }) : requesterCredentials;
          const prepared = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials: launchCredentials,
            attribution, machineAdmission: context.machineAdmission, verifyMachineAdmissionCurrent: context.verifyMachineAdmissionCurrent,
            ...(launchCredentials.heldWorkflowRun ? { actionChoices: projectRequesterActionChoicesV1(defaultActions, 1) } : {}),
            boundary: { serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', happyHomeDir: homeDir,
              getObservedServerIdentityId: () => 'srv_home' } });
          if (!prepared) throw new Error('Workflow requester bootstrap is missing');
          onTestFinished(prepared.cleanupOnFailure);
          const nativeTools = (actorAccountId: string, admittedInstallationId = installationId) => openNativeReviewTools({
            context, requester: prepared.admitted, installedExecutor, directory: homeDir, runId,
            actorAccountId, installationId: admittedInstallationId, reviewVerification: options?.reviewVerification, approvalProfileId,
          });
          const ingress = await nativeTools(requester);
          const verdict = first ? 'confirm' : 'dismiss';
          const decisionFor = (commentId: string) => ({
            reviewId: binding.reviewId, commentId, expectedServerRevision: findings.get(commentId)!.structural.serverRevision,
            disposition: first ? 'suggest_fix' : 'suggest_ignore', reason: `${verdict} evidence for ${commentId}`,
            ...(first && commentId === findingIds[0] ? { check: tried } : {}),
            ...(first && commentId === findingIds[1] ? { check: { kind: 'read' } } : {}),
            clientMutationId: `verdict-${runId}-${commentId}`,
          });
          for (const id of findingIds) {
            const decision = decisionFor(id);
            const saved = await ingress('reviews.comments.setDisposition', decision);
            expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, result: { comment: {
              id, state: 'open', serverRevision: decision.expectedServerRevision + 1,
            } } });
          }
          if (first) {
            const decision = decisionFor('finding');
            const writesBeforeRefusals = post.mock.calls.length;
            const foreign = await nativeTools('installed-account');
            const unassignedInstallation = await nativeTools(requester, '00000000-0000-4000-8000-000000000a12');
            await expect(foreign('reviews.comments.setDisposition', decision))
              .resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
            await expect(unassignedInstallation('reviews.comments.setDisposition', decision))
              .resolves.toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
            await expect(ingress('reviews.comments.setDisposition', { ...decision, reviewId: 'foreign-review' }))
              .resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
            await expect(ingress('reviews.comments.transition', {
              reviewId: binding.reviewId, commentId: 'finding', expectedState: 'open', toState: 'dismissed',
              expectedServerRevision: decision.expectedServerRevision, reason: 'Verifier may only suggest', clientMutationId: 'refused-dismissal',
            })).resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
            const { reason: _reason, ...ordinaryDecision } = decision;
            await expect(ingress('reviews.comments.setDisposition', { ...ordinaryDecision, disposition: 'blocking' }))
              .resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
            expect(post).toHaveBeenCalledTimes(writesBeforeRefusals);
          }
          if (first) firstVerdict.resolve();
        })().catch((error: unknown) => {
          nativeFailure ??= error;
          firstVerdict.resolve();
          throw error;
        }) });
      const reviewers = engineReviewers([engine]);
      const outcome = await h.run(builtin('review-and-converge'), { reviewers, steps: [
        { kind: 'review', reviewers, instructions: 'Find defects' },
        { kind: 'verify', reviewers: engineReviewers([engine, otherEngine]), instructions: 'Verify persisted findings' },
      ] }, true, workflowRunId);
      if (nativeFailure) throw nativeFailure;
      expect(outcome.state).toBe('succeeded');
      expect(reviewId).toBeTruthy();
      expect(unexpectedWrites, 'Verdicts create no approval Artifact or Inbox write').toEqual([]);
      expect(h.notifications).toEqual([]);
      expect(verifierRunIds).toHaveLength(2);
      expect(new Set(verifierRunIds).size).toBe(2);
      const persistedRound = (await h.readReview(reviewId!))?.rounds[0];
      expect(persistedRound?.reviewerOutcomes?.filter(item => item.reviewerId.startsWith('step-2-')).map(item => item.runId))
        .toEqual(verifierRunIds);

      const reopened = executorFor();
      const person = { surface: 'cli', authority: 'present_user' } as const;
      const readAgain = async (viewer: ReturnType<typeof executorFor>) => {
        const response = await viewer.execute('reviews.comments.list', { reviewId, includeHistory: true }, person);
        if (!response.ok) throw new Error(response.error);
        return ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(response.result).items;
      };
      const reread = await readAgain(reopened);
      expect(reread.map(comment => comment.id)).toEqual(findingIds);
      const checks = reread.map(readReviewFindingChecksV1);
      const checker = { kind: 'workflow', runId: admittedVerifierWorkflowRunId, executionRunId: verifierRunIds[0] };
      expect(checks).toEqual([
        [expect.objectContaining({ by: checker, roundOrdinal: persistedRound?.ordinal, check: tried })],
        [expect.objectContaining({ by: checker, roundOrdinal: persistedRound?.ordinal, check: { kind: 'read' } })],
        [],
      ]);
      const reopenedCheck = checks[0]?.[0]?.check;
      const reopenedPicture = reopenedCheck?.kind === 'tried' && reopenedCheck.evidence.kind === 'test'
        ? reopenedCheck.evidence.picture?.file : undefined;
      if (!reopenedPicture) throw new Error('Expected to reopen the checker screenshot');
      expect(await readFile(join(homeDir, reopenedPicture.path))).toEqual(Buffer.from(pngBase64, 'base64'));
      for (const saved of reread) {
        const firstKey = `workflow:${admittedVerifierWorkflowRunId}:executionRun:${verifierRunIds[0]}`;
        const secondKey = `workflow:${admittedVerifierWorkflowRunId}:executionRun:${verifierRunIds[1]}`;
        expect(saved).toMatchObject({ state: 'open', serverRevision: 3,
          dispositions: { [firstKey]: 'suggest_fix', [secondKey]: 'suggest_ignore' },
          dispositionNotes: {
            [firstKey]: { reason: `confirm evidence for ${saved.id}`, at: 2,
              by: { kind: 'workflow', runId: admittedVerifierWorkflowRunId, executionRunId: verifierRunIds[0] } },
            [secondKey]: { reason: `dismiss evidence for ${saved.id}`, at: 3,
              by: { kind: 'workflow', runId: admittedVerifierWorkflowRunId, executionRunId: verifierRunIds[1] } },
          },
        });
        expect(saved.reviewTriageStatus).toBeUndefined();
      }
      expect(signedActors).toEqual(verifierRunIds.flatMap(executionRunId => findingIds.map(() => ({
        kind: 'workflow', runId: admittedVerifierWorkflowRunId, executionRunId,
      }))));
      const fix = { reviewId, destination: 'prompt' };
      await expect(reopened.execute('review.apply', fix, person)).resolves.toMatchObject({
        ok: true, result: { status: 'unchanged', commentIds: [] },
      });
      await expect(reopened.execute('reviews.comments.transition', {
        reviewId, commentId: 'finding', expectedState: 'open', toState: 'open',
        expectedServerRevision: 3, reviewTriageStatus: 'accept', clientMutationId: 'person-accepts',
      }, person)).resolves.toMatchObject({ ok: true, result: { comment: { state: 'open', reviewTriageStatus: 'accept' } } });
      await expect(reopened.execute('review.apply', fix, person)).resolves.toMatchObject({
        ok: true, result: { status: 'prepared', commentIds: ['finding'] },
      });
      const afterDecision = await readAgain(executorFor());
      expect(afterDecision.find(comment => comment.id === 'finding')).toMatchObject({
        state: 'open', reviewTriageStatus: 'accept', dispositions: reread[0]!.dispositions, dispositionNotes: reread[0]!.dispositionNotes,
        transitions: [expect.objectContaining({ transitionedBy: { kind: 'user', userId: requester }, reviewTriageStatus: 'accept' })],
      });
      expect(afterDecision.filter(comment => comment.reviewTriageStatus === 'accept').map(comment => comment.id)).toEqual(['finding']);
      expect(await readFile(workspaceFile, 'utf8')).toBe('const reviewed = true;');
    }));
  it.each([
    { checker: 'configured ACP', builtIn: true, declaresDenial: false },
    { checker: 'Codex', builtIn: true, declaresDenial: true },
    { checker: 'configured ACP', builtIn: false, declaresDenial: false },
    { checker: 'Codex', builtIn: false, declaresDenial: true },
    { checker: 'unknown capability', builtIn: false, declaresDenial: undefined },
    { checker: 'configured ACP with a nested input enabling the step', builtIn: false, declaresDenial: false, enabled: true },
    { checker: 'configured ACP with a nested input disabling the step', builtIn: false, declaresDenial: false, enabled: false },
    { checker: 'configured ACP explicitly testing the disabled step', builtIn: false, declaresDenial: false, enabled: false, testStep: 'check' },
    { checker: 'configured ACP testing another step', builtIn: false, declaresDenial: false, enabled: false, testStep: 'other' },
  ])('checks $checker at Start for a detached read-only step (built-in: $builtIn)', async ({ builtIn, declaresDenial, enabled, testStep }) => {
    const acpIdentity = { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' };
    const customAgent = { kind: 'agent' as const, identity: acpIdentity, definitionId: 'custom-checker' };
    const selected = declaresDenial === false ? customAgent : agentTarget;
    let codexDeclaresDenial = declaresDenial;
    const project = { machineId: workspace.machineId, directory: workspace.directory };
    const host = createWorkflowMaterializationHostV1({
      serverId: 'home',
      readAuthorizedSession: async () => null,
      isHomeEquivalent: () => false,
      readRoleSelection: async () => ({}),
      readLaunchProfile: async () => null,
      readWorkflowDefinition: async () => null,
      readHostActionContract: async (id) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      acpCatalogSnapshot: { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
        id: customAgent.definitionId, name: customAgent.definitionId, title: 'Custom checker',
        launch: { kind: 'command', command: 'custom-checker' }, createdAt: 0, updatedAt: 0,
      }] }) },
      callMachineAction: async ({ method, machineId }) => {
        expect(machineId).toBe(project.machineId);
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          const sessionCapabilities = { open: ['create'], delivery: ['newTurn'], cancel: true, executionRunContext: { versions: [1] } };
          const codexId = 'happier.agent.codex/codex';
          const acpId = 'happier.agent.custom-acp/custom-acp';
          return { protocolVersion: 1, projection: { v: 2, generation: 1, actionsById: {}, familiesById: {}, agentsById: {
            [codexId]: { id: codexId, title: 'Codex', identity: agentTarget.identity, catalogAgentId: 'codex',
              ...(codexDeclaresDenial === undefined ? {} : { capabilities: { sessions: { ...sessionCapabilities,
                ...(codexDeclaresDenial ? { workspaceWrites: 'deny' } : {}) } } }) },
            [acpId]: { id: acpId, title: 'Custom ACP', identity: acpIdentity, capabilities: { sessions: sessionCapabilities } },
          } } };
        }
        if (method === RPC_METHODS.CAPABILITIES_DETECT) {
          return { protocolVersion: 1, results: {
            'cli.happier.agent.codex/codex': { ok: true, data: { installed: true, version: null, latestVersion: null,
              update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
              platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
              dependencies: [] } },
            'tool.executionRuns': { ok: true, data: { available: true, features: { detachedScope: true },
              backends: { codex: { available: true } } } },
          } };
        }
        throw new Error(`Unexpected Machine request: ${method}`);
      },
    });
    const h = harness({ machineMaterialization: host });
    const participant = (target: typeof selected) => ({ kind: 'model', launch: { agentTarget: target,
      executionTarget: { serverId: 'home', machineId: project.machineId }, directory: { kind: 'path', path: project.directory } } });
    const definition = builtIn
      ? buildImplementReviewFindingsWorkflowV1({ reviewId: 'review', groups: [['finding']], checkFix: true })
      : WorkflowDefinitionV1Schema.parse({
        version: 1, defaults: { agentTarget: selected },
        inputs: enabled === undefined ? [] : [{ name: 'options', valueType: 'json', required: true }],
        blocks: [{
          kind: 'step', id: 'check', document: { text: 'Read the files', references: [], attachments: [] },
          execution: { executionTarget: { kind: 'detached_run' }, permissionMode: 'read-only' }, result: { kind: 'text' },
          ...(enabled === undefined ? {} : { onlyWhen: {
            kind: 'compare', operator: 'eq', left: { kind: 'input', name: 'options', path: ['check'] },
            right: { kind: 'literal', value: true },
          } }),
        }, ...(testStep === 'other' ? [{
          kind: 'step', id: 'other', document: { text: 'Ask Codex', references: [], attachments: [] },
          execution: { agentTarget, executionTarget: { kind: 'detached_run' } }, result: { kind: 'text' },
        }] : [])],
      });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: project.machineId, project } } as const;
    const runId = '00000000-0000-4000-8000-000000000a12';
    const start = await h.executeAction('workflow.run.start', { runId, source: { kind: 'inline', definition,
      ...(testStep ? { testStep: { fromOccurrencePath: { blockId: testStep, scope: [] } } } : {}) },
      inputs: builtIn ? { implementer: participant(agentTarget), checker: participant(selected) }
        : enabled === undefined ? {} : { options: { check: enabled } } }, context);
    if (declaresDenial === false && (testStep === 'check' || enabled !== false)) {
      expect(start, JSON.stringify(start)).toMatchObject({ ok: false, effectAttempted: false,
        errorCode: 'role_policy_unenforceable', error: 'This Agent can’t be limited to reading files. Choose another Agent.',
        details: { blockId: 'check', ...(builtIn ? { field: 'checker' } : {}) } });
      expect(() => h.openRetainedSnapshot(runId)).toThrow('Missing admitted Workflow');
      expect(h.sessionInputs).toEqual([]);
      expect(h.launches).toEqual([]);
      expect(h.events).toEqual([]);
      return;
    }
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    const snapshot = h.openRetainedSnapshot(runId);
    expect(snapshot.materializedLeaves.find(leaf => leaf.blockId === 'check')?.selection).toMatchObject({
      agentTarget: selected, permissionMode: 'read-only',
    });
    if (!builtIn && declaresDenial === true) {
      codexDeclaresDenial = false;
      const nextRunId = '00000000-0000-4000-8000-000000000a13';
      const repeat = await h.executeAction('workflow.run.start', { runId: nextRunId,
        source: { kind: 'inline', definition, replay: { runId } } }, context);
      expect(repeat, JSON.stringify(repeat)).toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(h.openRetainedSnapshot(nextRunId).materializedLeaves).toEqual(snapshot.materializedLeaves);
    }
  });

  it.each([
    { name: 'Machine custodian checks a commit', custodianAccountId: 'account', workingTree: false, selfCheck: false },
    { name: 'guest requester checks a worktree edit without a new HEAD', custodianAccountId: 'installed-account', workingTree: true, selfCheck: false },
    { name: 'the authenticated fixer cannot confirm their own work', custodianAccountId: 'account', workingTree: false, selfCheck: true },
    { name: 'captured worktree is pruned before the checker can open it', custodianAccountId: 'account', workingTree: true, selfCheck: false, pruned: true },
  ])('checks the resolved finding and reopens it when an Agent Session starts the implementation Workflow ($name)', async ({ custodianAccountId, workingTree, selfCheck, pruned }) => {
      const requester = 'account';
      const tokenFor = (id: string) => `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`;
      const requesterCredentials: StoredCredentials = { token: tokenFor(requester), encryption: null };
      const installedCredentials = { token: tokenFor(custodianAccountId), encryption: null };
      const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1 });
      const authorize = (header: unknown) => expect(header).toBe(`Bearer ${requesterCredentials.token}`);
      const { io } = await vi.importActual<typeof import('socket.io-client')>('socket.io-client');
      socket.io.mockImplementation(io);
      onTestFinished(() => { socket.io.mockReset(); });
      const home = await createProjectSessionRuntimeFixture({
        accountId: requester, credentials: requesterCredentials, serverId: 'home', serverUrl: 'https://home.example.test',
        homeServerIdentityId: 'srv_home', accountSettings: AccountSettingsSchema.parse({ actionsSettingsV1: actionsSettings }),
        machineAccess: { custodianAccountId, role: 'manage' }, additionalAccountCredentials: [installedCredentials],
        async readAdditionalHttpResponse(url, config) {
          const path = new URL(url).pathname;
          if (path === '/v1/artifacts/review') {
            authorize(config?.headers?.Authorization);
            const review = await h.readReview('review');
            if (!review) throw new Error('Review unavailable');
            return { status: 200, data: { id: review.reviewId, ownerAccountId: requester, access: 'owner', publicAudience: 'none',
              encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1,
              header: encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: review.reviewId, title: review.title }),
              body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: review.rounds }) }),
              seq: 1, createdAt: 1, updatedAt: 1 } };
          }
          if (path === '/v1/reviews/comments/selected' || path === '/v1/reviews/comments') {
            authorize(config?.headers?.Authorization);
            return { status: 200, data: path.endsWith('/selected') ? { comment: stored() } : { items: [stored()], cursor: null } };
          }
          return undefined;
        },
      });
      const { directory: homeDir, installation: { installationId } } = home;
      await updateMachineRegistration(() => ({ machineId: workspace.machineId }));
      const machineAdmission = { actorAccountId: requester, custodianAccountId, machineId: workspace.machineId, installationId,
        role: 'manage' as const, encryptionMode: 'plain' as const };
      const repo = join(homeDir, 'project');
      await mkdir(repo);
      runGit(repo, ['init', '--initial-branch=main']);
      const file = join(repo, 'a.ts');
      const commit = (message: string) => {
        runGit(repo, ['add', '--', 'a.ts']);
        runGit(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', message]);
      };
      await writeFile(file, 'export const guarded = false;\n');
      commit('Initial comparison');
      const workingSource = { kind: 'workingTree', area: 'both' } as const;
      const registry = createTestGitScmBackendRegistry();
      const initialEdition = (await runWithScmAccountScope(requester,
        () => captureScmComparison({ cwd: repo, source: workingSource, registry }))).comparison;
      const initialHead = runGit(repo, ['rev-parse', 'HEAD']);
      let capturedForCheck: Awaited<ReturnType<typeof captureScmComparison>>['comparison'] | undefined;
      let openedForCheck: ReturnType<typeof ScmComparisonCaptureOutputSchema.parse> | undefined;
      const finding = (id: string, body: string) => ReviewCommentV1Schema.parse({
        v: 1, id, accountId: requester, reviewId: 'review', findingIdentity: (id === 'selected' ? 'a' : 'b').repeat(64),
        workspace: { machineId: workspace.machineId, path: repo }, sessionId: 'origin',
        anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
        body, bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: 'reviewer' }, state: 'open',
        reviewTriageStatus: 'accept', flags: {}, dispositions: {}, threadId: id, transitions: [],
        createdAt: 1, updatedAt: 1, serverRevision: 1,
      });
      let selected = finding('selected', 'Selected race appears after restart');
      const outside = finding('outside', 'Outside group should never appear');
      const reason = 'The race is still reachable after restart.';
      const runId = '11111111-1111-4111-8111-111111111123';

      const stored = (): StoredReviewCommentV1 => {
        const { structural, sensitive } = splitReviewCommentV1(selected);
        return { v: 1, structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ mode: 'plain', structural, sensitive }) };
      };
      let checkerRunId: string | undefined;
      let checkedFix: unknown;
      let checkerReopen: unknown;
      let checkerSuggestion: unknown;
      let ordinaryReadOnlyChecked = false;
      let nativeFailure: unknown;
      let preparedStructural: StoredReviewCommentV1['structural'] | undefined;
      const receipt = 'checker-reopen-receipt';
      const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        authorize(config?.headers?.Authorization);
        const path = new URL(url).pathname;
        const principal = ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(
          Buffer.from(String(config?.headers?.[REVIEW_COMMENT_PRINCIPAL_HEADER_V1]), 'base64url').toString('utf8'),
        ));
        expect(principal).toMatchObject({ actor: { kind: 'workflow', runId, executionRunId: checkerRunId },
          proof: { machineId: workspace.machineId, installationId, method: 'POST', path } });
        if (path === '/v1/reviews/comments/mutations/prepare') {
          const request = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
          expect(request.mutation.input).toMatchObject({ reviewId: 'review', commentId: selected.id,
            expectedServerRevision: selected.serverRevision });
          expect(['reviews.comments.transition', 'reviews.comments.setDisposition']).toContain(request.mutation.actionId);
          const { structural, sensitiveEnvelope } = stored();
          const { records, failed } = deriveReviewCommentStructuralMutationV1({ mutation: request.mutation, accountId: requester,
            actor: principal.actor, current: [structural], runtime: { now: () => selected.serverRevision + 1, createId: prefix => `${prefix}-${selected.serverRevision}` } });
          preparedStructural = records[0]?.structural;
          const previous = { structural, source: { v: 1, layout: 'canonical_v1', envelope: sensitiveEnvelope } };
          return { status: 200, data: { v: 1, request, receipt,
            records: records.map(record => ({ ...record, previous })), replayed: false, failed } };
        }
        expect(path).toBe('/v1/reviews/comments/mutations/commit');
        const commit = ReviewCommentCommitMutationRequestV1Schema.parse(body);
        expect(commit.receipt).toBe(receipt);
        const record = commit.records[0];
        if (!preparedStructural || !record || record.commentId !== preparedStructural.id) throw new Error('Missing prepared reopen');
        const comment: StoredReviewCommentV1 = { v: 1, structural: preparedStructural, sensitiveEnvelope: record.sensitiveEnvelope };
        const opened = openStoredReviewCommentV1({ mode: 'plain', stored: comment });
        if (opened.status !== 'available') throw new Error('The reopened finding was unreadable');
        selected = opened.comment;
        return { status: 200, data: { v: 1, comments: [comment], replayed: false, failed: [] } };
      });
      onTestFinished(() => { post.mockRestore(); });

      vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
      onTestFinished(() => { vi.unstubAllEnvs(); });
      const attribution = home.bootstrap.attribution;
      const boundary = { serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', happyHomeDir: homeDir,
        getObservedServerIdentityId: () => 'srv_home' };
      const materializeRequesterHome = vi.spyOn(daemonControlClient, 'requestExecutionRunConnectedServicesMaterialization')
        .mockImplementation(async request => ({ ok: true, result: { activationId: 'isolated-home', env: {},
        connectedServicesBindings: { v: 2, bindingsByServiceId: {} }, registration: { v: 1, activationId: 'isolated-home',
          runKey: request.runId, agentId: request.agentId, materializationKey: request.runId, sessionDirectory: request.cwd,
          connectedServicesBindings: { v: 2, bindingsByServiceId: {} }, connectedServiceSelectionsEnv: {}, materializedRoot: null } } }));
      const releaseRequesterHome = vi.spyOn(daemonControlClient, 'releaseExecutionRunConnectedServices')
        .mockResolvedValue({ ok: true, released: true });
      onTestFinished(() => { materializeRequesterHome.mockRestore(); releaseRequesterHome.mockRestore(); });
      const open: NonNullable<AgentRuntime['executionRuns']>['open'] = async request => {
        if (request.kind !== 'create') throw new Error('Unexpected native continuation');
        const ordinary = request.input.text.includes('Try the same review actions without verification.');
        if (!ordinary) {
          checkerRunId = request.runId;
          if (!capturedForCheck || !openedForCheck) throw new Error('The checker started before the host opened its captured comparison');
          expect(openedForCheck.success).toBe(!pruned);
          if (selfCheck) {
            // The Home fixture supplies the preceding resolution by this same authenticated execution.
            selected = { ...selected, transitions: selected.transitions.map(change => ({ ...change,
              transitionedBy: { kind: 'workflow', runId, executionRunId: request.runId },
            })) };
          }
        }
        const relay = request.mcpServers?.happier;
        if (!relay) throw new Error('Native Run did not publish the Happier MCP relay');
        const sessionContext = SessionMcpLocalContextSchema.parse({
          ...JSON.parse(await readFile(relay.env?.[SESSION_MCP_CONTEXT_FILE_ENV] ?? '', 'utf8')),
          bearerToken: relay.env?.[SESSION_MCP_BEARER_ENV],
        });
        return await openFiniteConversationFixture({ request, open() {
          let publish: Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0] | undefined;
          return {
            watch(listener) { publish = listener; return { dispose() { publish = undefined; } }; },
            async send(input) {
              publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
              publish?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
              try {
                const execute = (actionId: ActionId, operand: unknown) => callSessionMcpTool({
                  source: 'happier', toolName: 'action_execute', args: { actionId, input: operand }, sessionContext,
                });
                const reopen = { reviewId: 'review', commentId: selected.id, expectedState: 'resolved', toState: 'open',
                  expectedServerRevision: 2, clientMutationId: 'checker-reopens', reason };
                const suggestion = { reviewId: 'review', commentId: selected.id, expectedServerRevision: selected.serverRevision,
                  disposition: 'suggest_ignore', reason: 'The other occurrence is guarded.', clientMutationId: 'checker-suggests' };
                const commentId = ordinary ? selected.id : outside.id;
                const postCount = post.mock.calls.length;
                await expect(execute('reviews.comments.transition', { ...reopen, commentId }))
                  .resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
                await expect(execute('reviews.comments.setDisposition', { ...suggestion, commentId }))
                  .resolves.toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
                expect(post).toHaveBeenCalledTimes(postCount);
                if (ordinary) {
                  ordinaryReadOnlyChecked = true;
                } else {
                  checkedFix = await execute('reviews.comments.setDisposition', {
                    ...suggestion, reason: 'The fix guards both occurrences.', clientMutationId: 'checker-confirms',
                    suggestionReason: { kind: 'already_fixed' },
                  });
                  checkerReopen = await execute('reviews.comments.transition', {
                    ...reopen, expectedServerRevision: selected.serverRevision,
                  });
                  checkerSuggestion = await execute('reviews.comments.setDisposition', {
                    ...suggestion, expectedServerRevision: selected.serverRevision,
                  });
                }
              } catch (error) { nativeFailure = error; }
              publish?.({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant', text: 'Checked the fix.' });
              publish?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
              return { status: 'admitted' };
            },
            async dispose() {},
          };
        } });
      };
      const plugin = definePlugin({ id: 'acme.fix-checker', version: '1.0.0', displayName: 'Fixture checker',
        entrypoints: { daemon: './daemon.mjs' }, agents: { checker: { declaration: { title: 'Fixture checker', runtime: { kind: 'custom' },
          primary: 'executionRuns', capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true, workspaceWrites: 'deny' },
            tools: { delivery: 'native_mcp' } } }, factory: () => ({ executionRuns: { open } }) } } });
      const selectedAgent = { kind: 'agent' as const, identity: { pluginId: plugin.manifest.id, localId: 'checker' } };
      const pluginRuntime = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: homeDir, runtimeOptions: {
        scopedActionRuntime: { credentials: installedCredentials, actionsSettingsProvider: { getActionsSettings: () => actionsSettings } },
        resolveCurrentMachineId: () => workspace.machineId, externalActionHomeBinding: { serverId: 'home', serverIdentityId: 'srv_home' },
        agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, accountAutomation: true, requester: attribution },
          read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
      }, plugins: [{ manifest: plugin.manifest, files: {
        'daemon.mjs': `let open; export function configure(callback) { open = callback; return { activate }; }
          export function activate(api) { api.agents.register('checker', () => ({ executionRuns: { open } })); }`,
      }, instantiateCommittedModule(module) {
        if (typeof module.configure !== 'function') throw new Error('Native Agent boundary is unavailable');
        return module.configure(open) as import('@/plugins/runtime/types').PluginDaemonModuleNamespace;
      } }] });
      const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: pluginRuntime.registry });
      const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog({ resolveAgentIdentity: () => selectedAgent.identity });
      const manager = new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: homeDir, happyHomeDir: homeDir,
        sendAcp: async () => {}, machineId: workspace.machineId, runtimeAccountId: custodianAccountId,
        resolveExecutionRunProfileCatalog: () => ({ engineRegistry, profileCatalog }) });
      const transport = createWorkflowRunMachineTransport({ runId, credentials: requesterCredentials,
        requesterWorkAttributionV1: attribution, machineAdmission, boundary, isCurrent: async () => home.isHomeCurrent(),
        transport: { machineId: workspace.machineId, async invoke(method, request, options) {
          const bootstrap = options?.rpcContext?.requesterSessionBootstrap;
          if (!bootstrap) throw new Error('Detached requester bootstrap was not admitted');
          const ingress: RpcHandlerContext = { ...options?.rpcContext, signal: home.signal, localActionContext: options?.localActionContext };
          const handlers = new Map<string, RpcHandler>();
          registerExecutionRunActionRpcHandlers({ registerHandler: (name, handler) => { handlers.set(name, handler); } }, {
            defaultSessionId: null, machineId: workspace.machineId, serverId: 'home', runtimeAccountId: custodianAccountId,
            executor: createExecutionRunRpcActionExecutor({ manager, context: {
              sessionId: null, cwd: homeDir, machineId: workspace.machineId, serverId: 'home', serverUrl: boundary.serverHttpBaseUrl,
              runtimeAccountId: custodianAccountId, projectLaunchContext: { ingress, requester: { bootstrap, isCurrent: bootstrap.isCurrent },
                isCurrent: bootstrap.isCurrent, resolveRuntime: async () => null },
            }, policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
            isExecutionRunsEnabled: () => true }),
          });
          const handler = handlers.get(method);
          if (!handler) throw new Error(`Run RPC was not registered: ${method}`);
          return await handler(request, ingress);
        } },
      });
      const deps = createCliActionDeps({ credentials: requesterCredentials, token: requesterCredentials.token,
        sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: boundary.serverHttpBaseUrl,
        machineActionDirectTargetTransport: transport.transport });
      onTestFinished(async () => { await manager.dispose(); await transport.dispose(); await pluginRuntime.dispose(); });
      const h: ReturnType<typeof harness> = harness({ machineAdmission, comments: () => [selected, outside],
        useReviewCommentListFilters: true, scmHead: () => runGit(repo, ['rev-parse', 'HEAD']),
        scmComparison: async input => {
          expect(input.cwd).toBe(repo);
          const reply = ScmComparisonCaptureOutputSchema.parse(await runWithScmAccountScope(requester,
            () => executeScmActionOperation({ actionId: 'scm.diffSummary.capture', input, workingDirectory: repo,
              registry, authorizeSession: async sessionId => sessionId === undefined })));
          if (selected.state !== 'resolved') return reply;
          if (input.comparisonId) {
            expect(input.comparisonId).toBe(capturedForCheck?.id);
            openedForCheck = reply;
          } else if (reply.success) {
            capturedForCheck = reply.comparison;
            if (pruned) {
              const capturedOid = capturedForCheck.endpoints.after!;
              const objectPath = runGit(repo, ['rev-parse', '--path-format=absolute', '--git-path', `objects/${capturedOid.slice(0, 2)}/${capturedOid.slice(2)}`]);
              // Remove only this disposable fixture's captured snapshot before the host opens it for checking.
              await unlink(objectPath);
              expect(() => runGit(repo, ['show', `${capturedOid}:a.ts`])).toThrow();
              expect(await readFile(file, 'utf8')).toContain('guarded = true');
            }
          }
          return reply;
        }, projectDirectory: repo,
        additionalEngine: buildBackendTargetKeyV2(selectedAgent), requesterWorkAttributionV1: attribution, nativeDetachedRuns: deps,
        session: async (id) => {
          expect(id).toBe('fix');
          selected = ReviewCommentV1Schema.parse({ ...selected, state: 'resolved', serverRevision: 2, transitions: [{
            fromState: 'open', toState: 'resolved', transitionedAt: 2, serverRevision: 2,
            transitionId: 'fix-transition',
            transitionedBy: { kind: 'workflow', runId },
          }] });
          await writeFile(file, 'export const guarded = true;\n');
          if (!workingTree) commit('Fix the missing guard');
          return 'Fixed';
        },
      });
      await h.admitReview(ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine }], instructions: 'Find defects' }));
      const caller = { kind: 'session' as const, sessionId: 'origin', starterDepth: 0, turnDepth: 0 };
      const project = { machineId: workspace.machineId, directory: repo };
      const participant = { kind: 'model', launch: { agentTarget, executionTarget: { serverId: 'home', machineId: workspace.machineId },
        directory: { kind: 'path', path: repo } } };
      const definition = buildImplementReviewFindingsWorkflowV1({ reviewId: 'review', groups: [[selected.id]], checkFix: true });
      const start = await h.executeAction('workflow.run.start', {
        runId, source: { kind: 'inline', definition: WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [...definition.blocks, {
          kind: 'step', id: 'ordinary-read-only',
          document: { text: 'Try the same review actions without verification.', references: [], attachments: [] },
          execution: { agentTarget: selectedAgent, executionTarget: { kind: 'detached_run' }, permissionMode: 'read-only' },
          result: { kind: 'text' },
        }] }) }, inputs: { implementer: participant, checker: { ...participant, launch: { ...participant.launch, agentTarget: selectedAgent } } },
      }, {
        surface: 'agent', serverId: 'home', authority: 'account_automation', actionCaller: caller, machineAdmission,
        verifyMachineAdmissionCurrent: async () => true,
        defaultSessionId: caller.sessionId, callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project },
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        agentStartContext: { caller, baseline: { ...project, configuration: { permissionMode: 'default' } },
          roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4 },
      });
      expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(h.openRetainedSnapshot(runId).authorization.principal).toMatchObject({ kind: 'session', sessionId: 'origin' });
      const run = await h.runRetained(runId);
      if (nativeFailure) throw nativeFailure;
      expect(run, JSON.stringify({ run, checkerOpened: checkerRunId !== undefined,
        ordinaryReadOnlyChecked, failedSteps: h.store.list().filter(row => row.lifecycle === 'failed').map(row => [row.blockId, row.reason]) }))
        .toMatchObject({ state: 'succeeded' });
      const checker = h.launches.find(({ request }) => typeof request.instructions === 'string'
        && request.instructions.includes('Review review findings:'));
      expect(checker?.request.permissionMode).toBe('read_only');
      if (!capturedForCheck?.endpoints.after) throw new Error('The checker comparison has no exact end');
      const head = runGit(repo, ['rev-parse', 'HEAD']);
      if (workingTree) expect(head).toBe(initialHead);
      else expect(head).not.toBe(initialHead);
      expect(capturedForCheck.id).not.toBe(initialEdition.id);
      if (!pruned) expect(runGit(repo, ['show', `${capturedForCheck.endpoints.after}:a.ts`])).toContain('guarded = true');
      const edition = { id: capturedForCheck.id, ...(workingTree ? {} : { commit: head }) };
      const checkedFinding = { comparison: edition, bodyVersion: 1, expectedServerRevision: 2 };
      const instructions = checker?.request.instructions;
      if (typeof instructions !== 'string') throw new Error('Checker instructions are missing');
      const opened = openedForCheck;
      if (!opened) throw new Error('The SCM host did not report whether it could open the named edition');
      let comparisonUnavailableReason: string | undefined;
      if (pruned) {
        expect(opened).toMatchObject({ success: false, errorCode: 'DIFF_UNAVAILABLE' });
        if (opened.success) throw new Error('The missing Git snapshot opened');
        comparisonUnavailableReason = `${opened.errorCode}: ${opened.error}`;
        expect(instructions).toContain(comparisonUnavailableReason);
        expect(instructions).toContain('Any suggestion is advisory.');
      } else {
        expect(opened).toMatchObject({ success: true, comparison: { id: edition.id } });
        expect(instructions).toContain(head);
        expect(instructions).toContain(workingTree ? capturedForCheck.endpoints.after : head);
      }
      expect(checker?.options?.runtimeAccountContext?.reviewVerification).toEqual({
        reviewId: 'review', verify: true, commentIds: ['selected'],
        ...(comparisonUnavailableReason ? { comparisonUnavailableReason } : { checkedFindings: { selected: checkedFinding } }),
      });
      const checkerFindings: unknown = JSON.parse(instructions.split('Review review findings:\n')[1] ?? 'null');
      expect(checkerFindings).toMatchObject([{ id: selected.id, state: 'resolved', serverRevision: 2, body: selected.body }]);
      expect(checkerFindings).toHaveLength(1);
      expect(checkerRunId).toBeDefined();
      if (!checkedFix || typeof checkedFix !== 'object' || !('ok' in checkedFix) || checkedFix.ok !== true) {
        throw new Error(`The checker could not save its verdict: ${JSON.stringify(checkedFix)}`);
      }
      if (!('result' in checkedFix)) throw new Error('The checker did not return its saved advice');
      const verdict = ReviewCommentActionOutputSchemasV1['reviews.comments.setDisposition'].parse(checkedFix.result).comment;
      const priorComparison = { comparisonId: initialEdition.id, ...(workingTree ? {} : { reviewedHead: initialHead }) };
      expect(readReviewFindingFixCheckV1(verdict, priorComparison)).toBeUndefined();
      const fixCheck = readReviewFindingFixCheckV1(verdict, { comparisonId: edition.id });
      expect(fixCheck).toEqual(selfCheck || pruned ? undefined : { kind: 'checked' });
      const actorKey = `workflow:${runId}:executionRun:${checkerRunId}`;
      const evidence = verdict.extensions?.['happier.review.suggestion-reasons'];
      expect(evidence).toMatchObject({
        [actorKey]: { value: { kind: 'already_fixed' }, ...(selfCheck || pruned ? {} : { checkedFinding }) },
      });
      if (selfCheck || pruned) expect(evidence).not.toHaveProperty([actorKey, 'checkedFinding']);
      if (comparisonUnavailableReason) {
        expect(verdict.dispositionNotes?.[actorKey]?.reason).toContain(comparisonUnavailableReason);
      }
      expect(checkerReopen, JSON.stringify(checkerReopen)).toMatchObject({ ok: true, result: { comment: { state: 'open' } } });
      expect(checkerSuggestion, JSON.stringify(checkerSuggestion)).toMatchObject({ ok: true, result: { comment: { id: selected.id } } });
      expect(ordinaryReadOnlyChecked).toBe(true);
      const readAgain = createCliActionExecutor({ token: requesterCredentials.token, credentials: requesterCredentials, sessionId: '',
        mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => actionsSettings } });
      const reread = await readAgain.execute('reviews.comments.get', { reviewId: 'review', commentId: selected.id }, {
        surface: 'cli', authority: 'present_user',
      });
      if (!reread.ok) throw new Error(`The requester could not reopen the finding: ${JSON.stringify(reread)}`);
      const roundTrip = ReviewCommentActionOutputSchemasV1['reviews.comments.get'].parse(reread.result).comment;
      expect(roundTrip).toMatchObject({ accountId: requester, state: 'open', serverRevision: 5,
        dispositions: { [`workflow:${runId}:executionRun:${checkerRunId}`]: 'suggest_ignore' },
      });
      if (comparisonUnavailableReason) {
        expect(roundTrip.dispositionNotes?.[actorKey]?.reason).toContain(comparisonUnavailableReason);
      }
      expect(roundTrip.transitions.at(-1)).toMatchObject({ fromState: 'resolved', toState: 'open', reason,
        transitionedBy: { kind: 'workflow', runId, executionRunId: checkerRunId } });

      const verifiedReview = harness({ reviewCounts: { total: 0, needsDecision: 0 } });
      const reviewers = [{ kind: 'engine' as const, engineId: engine }];
      await expect(verifiedReview.run(builtin('review-and-converge'), { reviewers, steps: [
        { kind: 'review', reviewers, instructions: 'Find defects' },
        { kind: 'verify', reviewers, instructions: 'Verify persisted findings' },
      ] })).resolves.toMatchObject({ state: 'succeeded' });
      const [review, judge] = verifiedReview.launches.filter(({ request }) => request.intent === 'review');
      const { reviewId, roundOrdinal } = ReviewRoundBindingV1Schema.parse(
        (judge?.request.intentInput as { reviewRound?: unknown } | undefined)?.reviewRound,
      );
      expect(review?.options).not.toHaveProperty('reviewVerification');
      expect(judge?.request.permissionMode).toBe('read_only');
      expect(judge?.options?.reviewVerification).toEqual({ reviewId, roundOrdinal, verify: true });
    });

  it('verifies an authored pass in the selected Session and saves its suggestion without another panel', async () => {
    let comment = ReviewCommentV1Schema.parse({ v: 1, id: 'finding', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64),
      workspace: { machineId: 'machine', path: '/repo' }, sessionId: 'origin',
      anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      body: 'Potential defect', bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: 'builtin-run' },
      state: 'open', flags: {}, dispositions: {}, threadId: 'finding', transitions: [],
      createdAt: 1, updatedAt: 1, serverRevision: 1 });
    const writes: unknown[] = [];
    const verifier = { kind: 'agent' as const, agentId: 'session-agent', sessionId: 'origin' };
    const reason = 'The guard returns before the dereference';
    const sessionKey = 'agent:session-agent:origin';
    const h = harness({ comments: () => [comment], reviewCounts: { total: 1, needsDecision: 1 },
      commentWrite: async (actionId, input) => {
        expect(actionId).toBe('reviews.comments.setDisposition');
        writes.push(input);
        comment = ReviewCommentV1Schema.parse({ ...comment, serverRevision: 2,
          dispositions: { [sessionKey]: 'suggest_ignore' },
          dispositionNotes: { [sessionKey]: { by: verifier, at: 2, reason } },
        });
        return { comment };
      },
      session: async (id) => {
        expect(id).toBe('step-2-reviewer-1');
        const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
        const authority = settleSessionInputRequestV2({
          inputAdmissionReceipt, currentSessionPermissionCeiling: 'default',
          request: SessionInputRequestV2Schema.parse({ v: 2, producer: 'workflow', caller: { kind: 'host' },
            workflow: { purpose: 'invocation', runId: 'builtin-run', invocationRecordId: id },
            permission: { requestedPermissionCeiling: 'read-only' }, reviewVerification: h.pendingVerification.get('origin') }),
        });
        const actor: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId: 'home', defaultSessionId: 'origin',
          reviewCommentPrincipal: { actor: verifier },
          causalPermissionAuthority: readSessionInputCausalPermissionAuthorityV1(withSessionInputAuthority({}, authority), 'stored', inputAdmissionReceipt) };
        const page = await h.executeAction('reviews.comments.list', { reviewId: 'review' }, actor);
        expect(page).toMatchObject({ ok: true, result: { items: [{ id: 'finding', state: 'open' }] } });
        const saved = await h.executeAction('reviews.comments.setDisposition', { reviewId: 'review', commentId: 'finding',
          expectedServerRevision: 1, disposition: 'suggest_ignore', reason, clientMutationId: 'verify-finding-r1' }, actor);
        expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
        return { reviewOutcome: 'complete', summary: 'Verified', overviewMarkdown: 'Verified the persisted finding.',
          findings: [], questions: [], assumptions: [] };
      },
    });
    const reviewers = [{ kind: 'engine' as const, engineId: engine }];
    const reviewInput = ReviewStartInputSchema.parse({ reviewers, instructions: 'Review once', steps: [
      { kind: 'review', reviewers, instructions: 'Find defects' },
      { kind: 'verify', reviewers: [{ kind: 'session', session: { serverId: 'home', sessionId: 'origin' } }],
        instructions: 'Verify the persisted findings' },
    ] });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = await h.run(composed.definition, composed.inputs);
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state: 'completed' });
    expect(writes).toEqual([expect.objectContaining({ reviewId: 'review', commentId: 'finding', expectedServerRevision: 1,
      disposition: 'suggest_ignore', reason })]);
    expect(h.notifications).toEqual([]);
    expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(1);
    expect(h.sessionTargets).toEqual(['origin']);
    expect(h.pendingVerification.get('origin')).toEqual({ reviewId: binding.reviewId, verify: true });
    expect(h.aggregateReads).toEqual(['review']);
    expect(h.commentReads).toEqual([{ actionId: 'reviews.comments.list' }]);
    expect(h.events).not.toContain('check');
  });
  it.each(['admitted assignment', 'authored Workflow'] as const)('checks a Try it Session against the %s', async (assignment) => {
    const writes: unknown[] = [];
    const inputs: Array<{ sessionId: string; text: string; scope: ReviewVerificationScopeV1 | undefined }> = [];
    let sessionNumber = 0;
    let repaired = false;
    let viewerOfRun: string | undefined;
    const machineAdmission = {
      actorAccountId: 'account', custodianAccountId: 'machine-owner', machineId: workspace.machineId,
      installationId: '00000000-0000-4000-8000-000000000a13', role: 'manage', encryptionMode: 'plain',
    } as const;
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
      'review.new_round': ['agent'], 'workflow.run.start': ['agent'],
    } });
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'tester-finding', accountId: 'account', reviewId: 'review',
      findingIdentity: 'b'.repeat(64), workspace: { machineId: 'machine', path: '/repo' }, sessionId: 'tester-session',
      body: 'Saved filter disappeared', bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: 'tester-finding', transitions: [],
      anchor: { kind: 'finding', runId: 'builtin-run', findingId: 'filter' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'proposed', serverRevision: 1, createdAt: 1, updatedAt: 1 });
    const address = { scenarioId: 'filters', stepId: 'reopen', targetId: 'phone', occurrence: 1, attempt: 1 };
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 },
      freshSessionId: () => `tester-session-${++sessionNumber}`,
      machineAdmission, actionsSettings,
      workflowRunAccess: runId => runId === viewerOfRun ? 'view' : 'owner',
      sessionInputEnqueue: async request => {
        inputs.push({ sessionId: request.sessionId, text: request.text, scope: request.reviewVerification });
        return { status: 'accepted', localId: `tester-input-${inputs.length}` };
      },
      readTryItView: async ({ browserSessionId }) => {
        const failed = inputs.find(input => input.sessionId === browserSessionId)?.scope?.tryIt?.profileId === 'billing-profile';
        return { machineName: 'QA computer',
          recordings: [{ recordingId: browserSessionId, sessionId: browserSessionId, coverage: 'partial',
            chapters: ['reopen', 'save'].map((chapterId, index) => ({ v: 1, chapterId, actionKind: 'check' as const,
              requesterClass: 'agent' as const, status: 'succeeded' as const, diagnosticsRefs: [],
              startOffsetMs: index * 100, endOffsetMs: (index + 1) * 100,
            })),
          }],
          actions: [{
            requestId: 'host-check', actionId: 'browser.automation.check', status: 'succeeded', timelineEntryId: 'reopen',
            pageUrl: failed ? 'https://ledger.example.test/filters?sort' : 'https://ledger.example.test/my-saved-filters',
            check: { met: repaired || !failed, expected: 'Saved filter', observed: failed && !repaired ? 'All statuses' : 'Saved filter' },
          }, {
            requestId: 'save-check', actionId: 'browser.automation.check', status: 'succeeded', timelineEntryId: 'save',
            check: { met: true, expected: 'Saved filter', observed: 'Saved filter' },
          }],
        };
      },
      session: (stepId) => {
        const failed = stepId === 'step-1-reviewer-1';
        const targetId = failed ? 'phone' : 'desktop';
        return { reviewOutcome: 'complete', summary: 'Tried saved filters', findings: failed && !repaired ? [{
          id: 'filter', title: 'Saved filter disappeared', summary: 'The saved filter was missing after reopen.',
          severity: 'high', category: 'correctness', tryItStep: address,
        }] : [], questions: [], assumptions: [],
        tryIt: { scenarios: [{ scenarioId: 'filters', title: 'Saved filters', steps: [
          { stepId: 'open', title: 'Open filters', targetId, verdict: 'passed', requestIds: [] },
          { stepId: 'reopen', title: 'Reopen Ledger', targetId, verdict: 'passed',
            requestIds: failed ? ['host-check', 'unknown-request'] : ['host-check'] },
          { stepId: 'unassigned', title: 'Unassigned size', targetId: failed ? 'desktop' : 'phone',
            verdict: 'failed', requestIds: ['host-check'] },
        ] }, ...(failed ? [
          { scenarioId: 'save', title: 'Save a filter', steps: [
            { stepId: 'save', title: 'Save the filter', targetId, verdict: 'passed', requestIds: ['save-check'] },
          ] },
          { scenarioId: 'export', title: 'Export filters', steps: [
            { stepId: 'export', title: 'Export the list', targetId, verdict: repaired ? 'passed' : 'could_not_do', requestIds: [] },
          ] },
          { scenarioId: 'archive', title: 'Archive a filter', steps: [
            { stepId: 'archive', title: 'Archive the filter', targetId, verdict: 'not_run', requestIds: [] },
          ] },
        ] : [])], notCovered: ['Export'] } };
      },
      commentWrite: async (_actionId, input) => { writes.push(input); return { comment }; },
    });
    const reviewer = { kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: 'machine' },
      directory: { kind: 'path', path: '/repo' }, agentTarget, permissionMode: 'yolo' } };
    const testerInstructions = "Use the test invoice and don't send mail. Try opening, reopening, saving, and exporting filters.";
    const step = { kind: 'try', instructions: testerInstructions,
      reviewers: [{ ...reviewer, targetIds: ['phone'] }, { ...reviewer, targetIds: ['desktop'] }],
      tryIt: { app: { url: 'https://ledger.example.test', name: 'Ledger' }, targets: [
        { targetId: 'phone', kind: 'browser', viewport: { width: 412, height: 839 } },
        { targetId: 'desktop', kind: 'browser', viewport: { width: 1920, height: 1080 } },
      ] } };
    const request = { sessionId: 'origin', cwd: workspace.directory, scope: 'repository',
      reviewers: [reviewer], instructions: 'Try the app', steps: [
        { ...step, reviewers: [step.reviewers[0]], tryIt: { ...step.tryIt, signIn: { profileId: 'billing-profile', name: 'Billing tester' } } },
        { ...step, reviewers: [step.reviewers[1]], tryIt: { ...step.tryIt, signIn: { profileId: 'support-profile', name: 'Support tester' } } },
      ] };
    const reviewInput = ReviewStartInputSchema.parse(request);
    for (const targetIds of [[], ['unknown']]) {
      expect(ReviewStartInputSchema.safeParse({ ...request, steps: [{ ...step, reviewers: [{ ...reviewer, targetIds }] }] }).success).toBe(false);
    }
    expect(ReviewStartInputSchema.safeParse({ ...request, reviewers: [{ ...reviewer, targetIds: ['phone'] }] }).success).toBe(false);
    expect(ReviewStartInputSchema.safeParse({ ...request, steps: [
      { kind: 'verify', instructions: step.instructions, reviewers: step.reviewers },
    ] }).success).toBe(false);
    const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'read-only',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' },
    } as const;
    if (assignment === 'authored Workflow') {
      const binding = await h.admitReview(reviewInput);
      const built = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
      await expect(h.run(built.definition, built.inputs)).rejects.toThrow('"reason":"review_output_unavailable"');
      expect(inputs).toEqual([]);
      expect(h.store.list()).toContainEqual(expect.objectContaining({
        blockId: 'step-1-reviewer-1', lifecycle: 'failed', reason: 'invalid_reference_scope',
      }));
      return;
    }
    const start = await h.executeAction('review.start', reviewInput, ui);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!start.ok) throw new Error('Try it start declined');
    const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: unknown };
    const binding = ReviewRoundBindingV1Schema.parse(reviewRound);
    await expect(h.runRetained(run.id)).resolves.toMatchObject({ state: 'succeeded' });
    const outcomes = [
      { reviewerId: 'step-1-reviewer-1', tryIt: { appName: 'Ledger', machineName: 'QA computer', signInName: 'Billing tester', targets: [{ targetId: 'phone' }], steps: expect.arrayContaining([expect.objectContaining({ verdict: 'passed' }),
        expect.objectContaining({ stepId: 'reopen', verdict: 'failed', pageUrl: 'https://ledger.example.test/filters?sort',
          actions: [expect.objectContaining({ requestId: 'host-check' })], expected: 'Saved filter', observed: 'All statuses',
          reason: expect.stringContaining('unknown-request') })]),
        notCovered: ['Export'] } },
      { reviewerId: 'step-2-reviewer-1', tryIt: { appName: 'Ledger', machineName: 'QA computer', signInName: 'Support tester',
        targets: [{ targetId: 'desktop' }], steps: [{ verdict: 'passed' },
          { stepId: 'reopen', verdict: 'passed', pageUrl: 'https://ledger.example.test/my-saved-filters' }] } },
    ];
    expect((await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes).toMatchObject(outcomes);
    const prompts = inputs.map(input => input.text);
    expect(prompts).toEqual(expect.arrayContaining([
      expect.stringContaining('"targetId":"phone","kind":"browser","viewport":{"width":412,"height":839}'),
      expect.stringContaining('"targetId":"desktop","kind":"browser","viewport":{"width":1920,"height":1080}'),
    ]));
    for (const prompt of prompts) expect(prompt.includes('"targetId":"phone"') && prompt.includes('"targetId":"desktop"')).toBe(false);
    expect(inputs).toHaveLength(2);
    for (const { sessionId, text, scope } of inputs) {
      const match = text.match(/^Try only these targets in this Session's Browser: (.+)[.]$/m);
      if (!match) throw new Error('Try it prompt did not name the assigned Browser target');
      const targets: Array<{ viewId: string }> = JSON.parse(match[1]!);
      expect(scope).toEqual({ reviewId: binding.reviewId, verify: true, tryIt: {
        browserSessionId: sessionId, origin: 'https://ledger.example.test', viewIds: targets.map(target => target.viewId),
        profileId: text.includes('"targetId":"phone"') ? 'billing-profile' : 'support-profile',
      } });
    }
    expect(writes).toEqual([expect.objectContaining({ evidence: expect.arrayContaining([{
      kind: 'tryIt', ...binding, ...address, reviewerId: 'step-1-reviewer-1',
    }]) })]);

    const machineContext = { ...ui, externalActionTarget: { kind: 'machine', machineId: workspace.machineId } } as const;
    const caller = { kind: 'session' as const, sessionId: 'origin', starterDepth: 0, turnDepth: 0 };
    const project = { machineId: workspace.machineId, directory: workspace.directory };
    const agentContext = {
      ...machineContext, surface: 'agent', authority: 'account_automation', actionCaller: caller, machineAdmission,
      verifyMachineAdmissionCurrent: async () => true,
      externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      agentStartContext: { caller, baseline: { ...project, configuration: { permissionMode: 'read-only' } },
        roles: {}, callerPermissionCeiling: 'read-only', ledSubtreeSessionIds: [], workDepthLimit: 4 },
    } satisfies ActionExecutorContext;
    const admitAnother = async (runId: string, tryItScope: 'everything' | 'failed_only') => {
      const result = await h.executeAction('review.new_round', { runId, continuedReviewId: binding.reviewId, tryItScope },
        tryItScope === 'failed_only' ? agentContext : machineContext);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created', run: { ownerAccountId: 'account' } } });
      if (!result.ok) throw new Error('Try it continuation declined');
      const id = (result.result as { run: { id: string } }).run.id;
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
      return id;
    };
    const startAnother = async (runId: string, tryItScope: 'everything' | 'failed_only') => {
      const id = await admitAnother(runId, tryItScope);
      await expect(h.runRetained(id)).resolves.toMatchObject({ state: 'succeeded' });
      return id;
    };
    const repeated = await startAnother(run.id, 'everything');
    expect((await h.readReview(binding.reviewId))?.rounds).toMatchObject([
      { ordinal: binding.roundOrdinal, reviewerOutcomes: outcomes },
      { ordinal: binding.roundOrdinal + 1, reviewerOutcomes: outcomes },
    ]);
    const before = (await h.readReview(binding.reviewId))!.rounds;
    viewerOfRun = repeated;
    try {
      await expect(h.executeAction('review.new_round', { runId: repeated, continuedReviewId: binding.reviewId, tryItScope: 'failed_only' },
        machineContext)).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
    } finally {
      viewerOfRun = undefined;
    }
    expect((await h.readReview(binding.reviewId))!.rounds).toEqual(before);
    const from = (ref: { scenarioId: string; stepId: string; targetId: string }) => ({
      ...ref, occurrence: 1, attempt: 1, reviewId: binding.reviewId, roundOrdinal: binding.roundOrdinal + 1,
      reviewerId: ref.targetId === 'phone' ? 'step-1-reviewer-1' : 'step-2-reviewer-1',
    });
    const saved = from({ scenarioId: 'save', stepId: 'save', targetId: 'phone' });
    const clean = from({ scenarioId: 'filters', stepId: 'reopen', targetId: 'desktop' });
    const notRun = from({ scenarioId: 'archive', stepId: 'archive', targetId: 'phone' });
    const retried = await startAnother(repeated, 'failed_only');
    repaired = true;
    const repairedRun = await startAnother(retried, 'failed_only');
    const after = (await h.readReview(binding.reviewId))!.rounds;
    expect(after.slice(0, 2)).toEqual(before);
    expect(inputs).toHaveLength(6);
    for (const prompt of inputs.slice(4).map(input => input.text)) {
      expect(prompt).toContain(testerInstructions);
      expect(prompt.slice(prompt.indexOf(testerInstructions) + testerInstructions.length))
        .toContain('Try only these expectations');
      expect(prompt).toContain('"scenarioId":"filters"');
      expect(prompt).toContain('"scenarioId":"export"');
      expect(prompt).not.toContain('"scenarioId":"save"');
      expect(prompt).not.toContain('"scenarioId":"archive"');
      expect(prompt).not.toContain('"targetId":"desktop"');
    }
    for (const [index, round] of after.slice(2).entries()) {
      const billingRecording = inputs[2]!.sessionId;
      const supportRecording = inputs[3]!.sessionId;
      expect(round.reviewerOutcomes).toMatchObject([
        { reviewerId: 'step-1-reviewer-1', tryIt: {
          recordings: expect.arrayContaining([expect.objectContaining({ recordingId: billingRecording, sessionId: billingRecording })]),
          steps: expect.arrayContaining([
            expect.objectContaining({ stepId: 'reopen', verdict: index === 0 ? 'failed' : 'passed' }),
            expect.objectContaining({ stepId: 'export', verdict: index === 0 ? 'could_not_do' : 'passed' }),
            expect.objectContaining({ stepId: 'save', verdict: 'passed', carriedFrom: saved,
              moments: [{ recordingId: billingRecording, chapterId: 'save' }] }),
            expect.objectContaining({ stepId: 'archive', verdict: 'not_run', carriedFrom: notRun }),
          ]),
        } },
        { reviewerId: 'step-2-reviewer-1', tryIt: {
          recordings: [expect.objectContaining({ recordingId: supportRecording, sessionId: supportRecording })],
          steps: expect.arrayContaining([
            expect.objectContaining({ stepId: 'reopen', verdict: 'passed', carriedFrom: clean,
              moments: [{ recordingId: supportRecording, chapterId: 'reopen' }] }),
          ]),
        } },
      ]);
      expect(round.reviewerOutcomes?.[1]?.runId).toBeUndefined();
    }
    const empty = await admitAnother(repairedRun, 'failed_only');
    await expect(h.runRetained(empty)).resolves.toMatchObject({ state: 'interrupted', reason: 'review_reviewer_retry_unavailable' });
    expect((await h.readReview(binding.reviewId))!.rounds).toEqual(after);
    expect(inputs).toHaveLength(6);
  });

  it('tries and reopens the same expectations at two Browser sizes for one tester', async () => {
    const targetSizes = {
      phone: { width: 390, height: 844 },
      desktop: { width: 1360, height: 840 },
    };
    const targets = Object.entries(targetSizes).map(([targetId, viewport]) => ({ targetId, kind: 'browser' as const, viewport }));
    const turns: Array<{ text: string; opens: Array<ReturnType<typeof BrowserOpenViewCommandV1Schema.parse>> }> = [];
    let repaired = false;
    let sessionNumber = 0;
    const stepsFor = (targetId: string) => ['filters', 'invoices'].map(scenarioId => ({
      scenarioId, targetId, stepId: 'check', requestId: `${targetId}-${scenarioId}`,
      title: scenarioId === 'filters' ? 'Saved filters survive reopening' : 'Invoices remain visible',
    }));
    const h = harness({
      useWorkflowActionIngress: true,
      freshSessionId: () => `size-tester-${++sessionNumber}`,
      sessionInputEnqueue: async request => {
        const opens = targets.flatMap(({ targetId }) => {
          const prefix = `- "${targetId}", open: browser.view.open `;
          const line = request.text.split('\n').find(value => value.startsWith(prefix));
          return line ? [BrowserOpenViewCommandV1Schema.parse({
            ...JSON.parse(line.slice(prefix.length)), browserSessionId: request.sessionId,
          })] : [];
        });
        turns.push({ text: request.text, opens });
        expect(request.reviewVerification?.tryIt?.viewIds).toEqual(opens.map(({ viewId }) => viewId));
        return { status: 'accepted', localId: `size-input-${turns.length}` };
      },
      readTryItView: async ({ browserSessionId, viewId }) => {
        const open = turns.at(-1)?.opens.find(item => item.viewId === viewId && item.browserSessionId === browserSessionId);
        if (!open || open.target.kind !== 'externalUrl') throw new Error('Try it did not open the addressed Browser test view');
        const { targetId } = open.target;
        const viewport = open.emulation?.kind === 'custom'
          ? { width: open.emulation.width, height: open.emulation.height } : undefined;
        const actions = stepsFor(targetId).map(({ requestId, scenarioId, title }) => ({
          requestId, actionId: BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, status: 'succeeded' as const,
          input: { v: 1, browserSessionId, viewId, navigationGeneration: 0, automationRequestId: requestId,
            actionKind: 'check', requestedBy: 'agent', requesterRef: { kind: 'session', id: browserSessionId },
            timeoutMs: 2000, payload: { locator: `#${scenarioId}`, expect: { kind: 'count', value: 1 } } },
          timelineEntryId: requestId,
          check: { met: repaired || targetId !== 'phone' || scenarioId !== 'filters', expected: title },
        }));
        const end = targetId === 'phone' ? 100 : 200;
        return { viewport, actions, recordings: [{
          recordingId: viewId, sessionId: browserSessionId, coverage: 'complete',
          mediaRef: { refKind: 'sessionMedia', mediaId: viewId, mediaKind: 'video', mimeType: 'video/webm', sizeBytes: 500 },
          chapters: actions.map(({ requestId }, index) => ({ v: 1, chapterId: requestId, actionKind: 'check',
            requesterClass: 'agent', status: 'succeeded', diagnosticsRefs: [],
            startOffsetMs: index * 100 + end - 20, endOffsetMs: index * 100 + end, stillOffsetMs: index * 100 + end - 5,
          })),
        }] };
      },
      session: () => ({
        reviewOutcome: 'complete', summary: 'Tried saved filters', findings: [], questions: [], assumptions: [],
        tryIt: { scenarios: ['filters', 'invoices'].flatMap(scenarioId => {
          if (repaired && scenarioId !== 'filters') return [];
          const tried = (repaired ? ['phone'] : ['phone', 'desktop']).flatMap(stepsFor).filter(step => step.scenarioId === scenarioId);
          return [{ scenarioId, title: tried[0]!.title, steps: tried.map(({ targetId, stepId, title, requestId }) =>
            ({ stepId, title, targetId, verdict: 'passed', requestIds: [requestId] })) }];
        }), notCovered: [] },
      }),
    });
    const tester = { kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: workspace.machineId },
      directory: { kind: 'path', path: workspace.directory }, agentTarget, permissionMode: 'read-only' } };
    const context = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'read-only',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' },
    } as const;
    const start = await h.executeAction('review.start', ReviewStartInputSchema.parse({
      sessionId: 'origin', cwd: workspace.directory, scope: 'repository', reviewers: [tester], instructions: 'Try Ledger',
      steps: [{ kind: 'try', instructions: 'Check saved filters and visible invoices at both sizes', reviewers: [tester],
        tryIt: { app: { url: 'https://ledger.example.test' }, targets } }],
    }), context);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!start.ok) throw new Error('Try it start declined');
    const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: unknown };
    const binding = ReviewRoundBindingV1Schema.parse(reviewRound);
    await expect(h.runRetained(run.id)).resolves.toMatchObject({ state: 'succeeded' });
    expect(turns).toHaveLength(1);
    const [phone, desktop] = turns[0]!.opens;
    const outcome = (await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes?.[0];
    const report = outcome?.tryIt;
    expect(report?.targets).toMatchObject(targets);
    if (!outcome || !report || !phone || !desktop) throw new Error('Try it did not retain both targets in one tester report');
    expect(phone.viewId).not.toBe(desktop.viewId);
    expect(projectReviewTryItExpectationsV1(report).filter(item => item.scenarioId === 'filters')).toMatchObject([
      { title: 'Saved filters survive reopening', targetId: 'phone', verdict: 'failed',
        steps: [{ moments: [{ recordingId: phone.viewId, chapterId: 'phone-filters' }] }] },
      { title: 'Saved filters survive reopening', targetId: 'desktop', verdict: 'passed',
        steps: [{ moments: [{ recordingId: desktop.viewId, chapterId: 'desktop-filters' }] }] },
    ]);

    const filters = selectReviewComparisonScenariosV1(report).filter(item => item.scenarioId === 'filters');
    const capture = await h.executeAction(WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1, {
      kind: 'review', ...binding, reviewerId: outcome.reviewerId, scenarios: filters,
    }, context);
    expect(capture, JSON.stringify(capture)).toMatchObject({ ok: true });
    if (!capture.ok) throw new Error('Try it Save as test capture declined');
    const [phoneDraft, desktopDraft] = WorkflowReviewCaptureResultV1Schema.parse(capture.result).drafts;
    const browserOpenBody = (viewport: (typeof targets)[number]['viewport']) => [
      expect.objectContaining({ input: expect.objectContaining({ emulation: { kind: 'literal', value: { kind: 'custom', ...viewport } } }) }),
    ];
    for (const [saved, viewport] of [[phoneDraft, targetSizes.phone], [desktopDraft, targetSizes.desktop]] as const) {
      expect(saved?.definition).toMatchObject({ purpose: 'test',
        inputs: expect.arrayContaining([{ name: 'browser_size', required: false, valueType: 'json', default: { kind: 'custom', ...viewport } }]),
        blocks: [
          { body: [{ input: { emulation: { kind: 'input', name: 'browser_size' } } }] },
          { actionId: BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 },
        ],
      });
    }
    expect(captureReviewComparisonWorkflowV1(report, new Map(), 'https://base.ledger.example.test', filters)?.definition.blocks[0])
      .toMatchObject({ kind: 'parallel', branches: [
        { blocks: expect.arrayContaining([expect.objectContaining({ body: browserOpenBody(targetSizes.phone) })]) },
        { blocks: expect.arrayContaining([expect.objectContaining({ body: browserOpenBody(targetSizes.desktop) })]) },
      ] });
    const comparison = projectReviewBeforeAfterV1(report, { kind: 'unavailable', reason: 'run_not_found' });
    expect(comparison.steps.filter(({ address }) => address.scenarioId === 'filters')).toMatchObject([
      { address: { targetId: 'phone' }, after: { recordingId: phone.viewId, atMs: 95 } },
      { address: { targetId: 'desktop' }, after: { recordingId: desktop.viewId, atMs: 195 } },
    ]);

    repaired = true;
    const again = await h.executeAction('review.new_round', { runId: run.id, continuedReviewId: binding.reviewId, tryItScope: 'failed_only' },
      { ...context, externalActionTarget: { kind: 'machine', machineId: workspace.machineId } });
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!again.ok) throw new Error('Try it retry declined');
    await h.store.commitFrontier({ nextBlockOrdinal: 0 });
    await expect(h.runRetained((again.result as { run: { id: string } }).run.id)).resolves.toMatchObject({ state: 'succeeded' });
    expect(turns).toHaveLength(2);
    expect(turns[1]!.opens.map(open => open.target)).toMatchObject([{ targetId: 'phone' }]);
    const guidance = turns[1]!.text.split('\n').find(line => line.startsWith('Try only these expectations on this retry.'));
    expect(JSON.parse(guidance!.slice(guidance!.indexOf('[{')))).toMatchObject([{ scenarioId: 'filters', targetId: 'phone',
      steps: [{ stepId: 'check' }] }]);
    const reopened = (await h.readReview(binding.reviewId))?.rounds;
    expect(reopened?.[0]?.reviewerOutcomes?.[0]?.tryIt).toEqual(report);
    const retried = reopened?.[1]?.reviewerOutcomes?.[0]?.tryIt;
    expect(retried?.recordings).toEqual(expect.arrayContaining([
      expect.objectContaining({ targetId: 'phone', recordingId: turns[1]!.opens[0]!.viewId,
        mediaRef: expect.objectContaining({ mediaId: turns[1]!.opens[0]!.viewId }) }),
      expect.objectContaining({ targetId: 'desktop', recordingId: desktop.viewId,
        mediaRef: expect.objectContaining({ mediaId: desktop.viewId }) }),
    ]));
    expect(retried?.steps).toHaveLength(4);
    expect(retried?.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ scenarioId: 'filters', targetId: 'phone', verdict: 'passed',
        moments: [{ recordingId: turns[1]!.opens[0]!.viewId, chapterId: 'phone-filters' }] }),
      expect.objectContaining({ scenarioId: 'filters', targetId: 'desktop', verdict: 'passed',
        carriedFrom: expect.objectContaining({ ...binding, targetId: 'desktop' }),
        moments: [{ recordingId: desktop.viewId, chapterId: 'desktop-filters' }] }),
      expect.objectContaining({ scenarioId: 'invoices', targetId: 'phone', verdict: 'passed',
        carriedFrom: expect.objectContaining({ ...binding, targetId: 'phone' }),
        moments: [{ recordingId: phone.viewId, chapterId: 'phone-invoices' }] }),
    ]));
  });

  it.each(['failed_only', 'everything'] as const)('starts %s through the signed Review root after the only Try it step was blocked', async tryItScope => {
    let sourceAccess: 'owner' | 'view' = 'owner';
    let sessionNumber = 0;
    const h = harness({
      workflowRunAccess: () => sourceAccess,
      useWorkflowActionIngress: true,
      actionAutomations: createEmptyActionAutomationPort('account'),
      freshSessionId: () => `tester-session-${++sessionNumber}`,
      session: () => ({
        reviewOutcome: 'complete', summary: 'Could not open Ledger', findings: [], questions: [], assumptions: [],
        tryIt: { scenarios: [{ scenarioId: 'ledger', title: 'Ledger', steps: [{
          stepId: 'open', title: 'Open Ledger', targetId: 'phone', verdict: 'could_not_do', requestIds: [],
          reason: 'Browser was unavailable',
        }] }], notCovered: [] },
      }),
    });
    const tester = { kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: workspace.machineId },
      directory: { kind: 'path', path: workspace.directory }, agentTarget, permissionMode: 'read-only' } };
    const start = await h.executeAction('review.start', ReviewStartInputSchema.parse({
      sessionId: 'origin', cwd: workspace.directory, scope: 'repository', reviewers: [tester], instructions: 'Try Ledger',
      steps: [{ kind: 'try', instructions: 'Open Ledger', reviewers: [{ ...tester, targetIds: ['phone'] }],
        tryIt: { app: { url: 'https://ledger.example.test', name: 'Ledger' },
          targets: [{ targetId: 'phone', kind: 'browser', viewport: { width: 390, height: 844 } }] },
      }],
    }), { surface: 'ui', authority: 'present_user', callerPermissionMode: 'read-only', serverId: 'home',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' } });
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!start.ok) throw new Error('Try it start declined');
    const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: unknown };
    const { reviewId } = ReviewRoundBindingV1Schema.parse(reviewRound);
    await expect(h.runRetained(run.id)).resolves.toMatchObject({ state: 'succeeded' });
    const first = (await h.readReview(reviewId))?.rounds;
    expect(first?.[0]?.reviewerOutcomes?.flatMap(outcome => outcome.tryIt?.steps ?? [])).toEqual([
      expect.objectContaining({ stepId: 'open', verdict: 'could_not_do' }),
    ]);

    const handlers = new Map<string, RpcHandler>();
    registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      machineId: workspace.machineId, currentServerId: 'home',
      resolveAccountId: async () => 'account', resolveInstallationId: () => 'installation-1',
      receivingCustody: testAccountActionCustody,
      externalActionMachineRequestPrivateKey: tweetnacl.sign.keyPair().secretKey,
      // Home's signature/currentness check is the network boundary.
      verifyExecutionAuthorization: async () => true,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
      executor: { execute: h.executeAction },
    });
    const target = { kind: 'machine' as const, machineId: workspace.machineId };
    const receiveSigned = async (actionId: 'review.new_round' | 'workflow.run.start', requestId: string, input: unknown) => {
      const dispatch = authorizedDispatch({
        actionId,
        envelope: { v: 1, target, requestId, input },
        principal: { accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 }, authority: 'present_user' },
        placement: { machineId: workspace.machineId, target },
      });
      const receive = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!;
      const result = parseExternalActionDaemonDispatchResultV1(
        await receive(dispatch, { authorization: ACTION_API_SERVER_ORIGIN }));
      if (result?.kind !== 'response' || result.prepared.response.v !== 1) {
        throw new Error(`The signed Action response was not a plain relay response: ${JSON.stringify(result)}`);
      }
      return result.prepared.response.execution;
    };
    const startAgain = (requestId: string) => receiveSigned('review.new_round', requestId,
      { runId: run.id, continuedReviewId: reviewId, tryItScope });
    if (tryItScope === 'failed_only') {
      // The old App sent just this child. A valid requester and target do not supply the reviewed parent.
      await expect(receiveSigned('workflow.run.start', 'standalone-failed-only', {
        runId: globalThis.crypto.randomUUID(),
        source: { kind: 'inline', definition: { blocks: ['replay'] },
          replay: { runId: run.id, intent: 'another_round', tryItScope } },
      })).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
      sourceAccess = 'view';
      await expect(startAgain('viewer-retry')).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
      expect((await h.readReview(reviewId))?.rounds).toEqual(first);
      sourceAccess = 'owner';
    }
    const retried = await startAgain('owner-retry');
    expect(retried, JSON.stringify(retried)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!retried.ok) throw new Error('Try it retry declined');
    await h.store.commitFrontier({ nextBlockOrdinal: 0 });
    await expect(h.runRetained((retried.result as { run: { id: string } }).run.id)).resolves.toMatchObject({ state: 'succeeded' });
    expect((await h.readReview(reviewId))?.rounds).toHaveLength(2);
  });

  it('finishes executable coverage while a required human verdict remains visible without a Workflow hold', async () => {
    const principal = { kind: 'account' as const, accountId: 'account' };
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 }, reviewRequests: [
      { id: 'request', roundOrdinal: 1, principal, required: true, needsAccess: false },
    ] });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'person', principal, required: true }],
      instructions: 'Please review these changes' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    await expect(h.run(composed.definition, composed.inputs)).resolves.toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect(h.launches).toEqual([]);
    expect(h.sessionTargets).toEqual([]);
    expect(h.store.list().some(row => row.lifecycle === 'waiting_for_review')).toBe(false);
    expect(h.aggregateReads).toEqual([]);
    await expect(h.executeAction('review.get', { reviewId: binding.reviewId }, { surface: 'ui' })).resolves.toMatchObject({
      ok: true, result: { review: { state: 'completed' }, human: { requests: [{ required: true }],
        needsYou: { needsYou: true, requestedVerdict: true } } },
    });
  });
  it.each([{ hitLimit: false, expected: 'completed' }, { hitLimit: true, expected: 'partial' }] as const)(
    'materializes a Session reviewer finding and reopens its $expected coverage', async ({ hitLimit, expected }) => {
    const writes: unknown[] = [];
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'model-finding', accountId: 'account', reviewId: 'review',
      findingIdentity: 'b'.repeat(64), workspace: { machineId: 'machine', path: '/repo' }, sessionId: 'model-session',
      body: 'Unchecked input', bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: 'model-finding', transitions: [],
      anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'proposed', serverRevision: 1, createdAt: 1, updatedAt: 1 });
    const finding = { id: 'input', title: 'Unchecked input', summary: 'Validate before reading.', severity: 'high',
      category: 'correctness', filePath: 'a.ts', startLine: 1 };
    const h = harness({ freshSessionId: 'model-session', reviewCounts: () => ({ total: writes.length, needsDecision: writes.length }),
      comments: () => writes.length ? [comment] : [],
      session: () => ({ reviewOutcome: 'complete', summary: 'One defect', overviewMarkdown: 'One defect.',
        findings: [finding], questions: [], assumptions: [] }),
      ...(hitLimit ? { sessionInputResult: async (sessionId, localId) => {
        const answer = { seq: 2, id: 'review-answer', content: { t: 'plain' as const, v: {
          role: 'agent', content: { type: 'acp', agentId: 'codex',
            data: { type: 'text', text: `{"findings":[${JSON.stringify(finding)}` } },
        } } };
        const laterAnswer = { ...answer, seq: 4, id: 'other-turn-answer', content: { ...answer.content, v: {
          ...answer.content.v, content: { ...answer.content.v.content, data: { type: 'text', text: 'A later unowned answer' } },
        } } };
        const outcome = await readAssistantTurnOutcomeAfterCurrentUserTurn({
          localId, materializedSeq: 1, hostTurn: { turnId: 'review-turn', status: 'failed', startedAt: 1, updatedAt: 3,
            transcriptAnchors: { startUserMessageSeq: 1, endSeqInclusive: 3, finalAssistantMessageSeq: 2 },
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
              code: AGENT_TURN_OUTPUT_LIMIT, occurredAt: 3 },
          },
          transcript: { openContent: content => content.t === 'plain' ? content.v : null,
            readPage: async ({ afterSeq }) => [answer, laterAnswer].filter(row => row.seq > afterSeq) },
        });
        return outcome.kind === 'failed' ? outcome : resultFromAssistantTurnOutcome(outcome, { serverId: 'home', sessionId });
      } } : {}),
      commentWrite: async (actionId, input) => {
        expect(actionId).toBe('reviews.comments.create');
        writes.push(input);
        return { comment };
      },
    });
    const reviewInput = ReviewStartInputSchema.parse({ instructions: 'Review without changing code', reviewers: [{ kind: 'model',
      launch: { executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' }, agentTarget, permissionMode: 'yolo' } }] });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = await h.run(composed.definition, composed.inputs);
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state: expected,
      reviewerOutcomes: [{ outcome: expected,
        ...(hitLimit ? { reason: { errorCode: AGENT_TURN_OUTPUT_LIMIT, reviewOutcome: 'partial' } } : {}) }] });
    await expect(h.executeAction('reviews.comments.list', { reviewId: binding.reviewId }, { surface: 'ui' }))
      .resolves.toMatchObject({ ok: true, result: { items: [{ id: 'model-finding' }] } });
    expect(writes).toEqual([expect.objectContaining({ reviewId: 'review', sessionId: 'model-session',
      appearance: expect.objectContaining({ roundOrdinal: 1, reviewerId: 'step-1-reviewer-1', machineId: 'machine' }) })]);
    expect(h.launches).toEqual([]);
    expect(h.sessionTargets).toEqual(['model-session']);
    expect(h.aggregateReads).toEqual([]);
  });
  it.each([
    { source: 'own saved Workflow', confirmedCostWarning: false },
    { source: 'own saved Workflow', confirmedCostWarning: true },
    { source: 'colleague’s saved Workflow', confirmedCostWarning: true },
    { source: 'trigger set to Ask', confirmedCostWarning: true },
    { source: 'open approval', confirmedCostWarning: false },
    { source: 'open approval', confirmedCostWarning: true },
  ])('runs a saved Review with the requester policy for $source (legacy option $confirmedCostWarning)',
    async ({ source, confirmedCostWarning }) => {
    await withDeepSecSpawn(async ({ accountId, directory, bin, native, assertSpawned, assertReadOnlyRefusal }) => {
      const replayOpenApproval = source === 'open approval';
      let approval: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
      const artifactId = 'retained-review-approval';
      const approvalsCreate = vi.fn<NonNullable<ActionExecutorDeps['approvalsCreate']>>(async ({ request }) => {
        approval = structuredClone(request);
        return { artifactId };
      });
      const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [],
        blocks: [{ kind: 'action', id: 'review', actionId: 'review.start', input: {
          target: { kind: 'literal', value: { kind: 'detached' } },
          scope: { kind: 'literal', value: 'repository' },
          instructions: { kind: 'literal', value: 'Review the repository.' },
          ...(replayOpenApproval ? { newRoundCostConsent: { kind: 'literal', value: confirmedCostWarning } } : {}),
          reviewers: { kind: 'literal', value: [
            { kind: 'engine', engineId: deepSecEngine.engineId, connectedServices: null, options: { confirmedCostWarning, mode: 'repository_security_audit',
              preferredExecutablePath: join(bin, 'deepsec') }, runnerAgentTarget: otherAgentTarget },
            ...(!replayOpenApproval ? [{ kind: 'engine', engineId: otherEngine }] : []),
          ] },
        } }] });
      const h = harness({ accountId, projectDirectory: directory, nativeDetachedRuns: native, deepSecEngine, approvalsCreate,
        ...(replayOpenApproval ? {
          // A configured Ask uses the same durable carrier the removed cost Ask used.
          actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
            'review.start': { approvalRequiredSurfaces: ['agent', 'ui'] },
          } }),
          approvalsGet: async () => approval,
          approvalsUpdate: async ({ request }) => {
            approval = structuredClone(request);
            return { ok: true };
          },
        } : {}),
        savedDefinition: async ({ definitionId }) => ({
        definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, definition, metadata: { title: 'Saved Review' },
        savedBy: source === 'colleague’s saved Workflow' ? { kind: 'person', accountId: 'colleague' }
          : { kind: source === 'trigger set to Ask' ? 'person' : 'agent', accountId },
      }) });
      const target = { kind: 'machine', machineId: defaultWorkspace.machineId,
        project: { machineId: defaultWorkspace.machineId, directory } } as const;
      const startSaved = (runId: string, requestId: string, caller: Pick<ActionExecutorContext,
        'surface' | 'authority' | 'agentStartContext' | 'sessionAgentSpawnPolicyV1'>) => {
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
          binding: { serverIdentityId: 'home', accountId, custodianAccountId: accountId,
            authentication: { kind: 'account', tokenEpoch: 0 }, machineId: target.machineId, installationId: 'installation',
            requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
            target, admittedMachineRole: 'manage', actionId: 'workflow.run.start' } });
        return h.executeAction('workflow.run.start', {
          runId, source: { kind: 'saved', definitionId: 'saved-review', revision: { headerVersion: 1, bodyVersion: 1 } },
          executionTarget: { kind: 'detached_run' },
        }, { ...caller, callerPermissionMode: 'default', actionCaller: { kind: 'host' },
          runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home', actionRequestId: requestId,
          externalActionTarget: target, externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
            accountId, serverId: 'home', accountEncryptionMode: 'plain',
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null,
              randomBytes: () => { throw new Error('Plain Account needs no keys'); } }),
            isCurrent: async () => true, readArtifact: async () => null,
          } },
        });
      };
      const requestId = 'project-review-start';
      const started = await startSaved('00000000-0000-4000-8000-000000000a31', requestId,
        { surface: 'ui', authority: 'present_user' });
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!started.ok) throw new Error('Saved Workflow admission failed');
      const { run } = started.result as { run: { id: string } };
      const retained = h.openRetainedSnapshot(run.id);
      expect(retained.origin?.authenticatedStarterV1).toMatchObject({ requestRef: requestId,
        requester: { accountId, serverId: 'home' } });
      if (source === 'trigger set to Ask') {
        // The scheduler hands off this accepted origin for a trigger whose steps must ask.
        await h.runAccepted({ ...retained, source: { kind: 'automation', automationId: 'ask-trigger',
          definitionId: 'saved-review', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: { kind: 'person', accountId } },
        origin: { ...retained.origin!, triggerAsks: true, actionPolicy: { authority: 'account_automation' } } }, false, run.id);
      } else {
        await h.runRetained(run.id);
      }
      if (replayOpenApproval) {
        expect(approval).toMatchObject({ status: 'open', actionId: 'review.start',
          actionArgs: { newRoundCostConsent: confirmedCostWarning,
            reviewers: [{ options: { confirmedCostWarning } }] },
          executionOriginV1: { accountId, caller: { kind: 'workflowRun', runId: run.id,
            authenticatedStarterV1: { requestRef: requestId, requester: { accountId, serverId: 'home' } },
          } },
        });
        expect(h.launches).toEqual([]);

        const decision = await h.executeAction('approval.request.decide', { artifactId, decision: 'approve' },
          { surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: accountId,
            runtimeActionMachineId: target.machineId });
        expect(decision, JSON.stringify(decision))
          .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
        await assertSpawned();
        expect(approvalsCreate).toHaveBeenCalledOnce();
        return;
      }
      if (source === 'own saved Workflow') {
        await assertSpawned();
      } else {
        await assertReadOnlyRefusal(source === 'trigger set to Ask');
      }
      expect(approvalsCreate).not.toHaveBeenCalled();
    });
  });

  it('runs a multi-reviewer Review and reopens its older Workflow snapshot without a cost approval', async () => {
    await withDeepSecSpawn(async ({ accountId, directory, bin, native, assertSpawned }) => {
      const approvalsCreate = vi.fn(async () => ({ artifactId: 'unexpected-review-approval' }));
      const page = new AbortController();
      const h = harness({ accountId, projectDirectory: directory, deepSecEngine,
        onReviewCreated: () => {
          if (page.signal.aborted) return;
          expect(h.launches).toHaveLength(0);
          page.abort(createSocketRpcAbortError());
        },
        nativeDetachedRuns: native, approvalsCreate,
        prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
          pathIsDirectory: async () => true,
          inspectLocation: async () => ({ inspection: { rootPath: directory } }),
        }),
      });
      const ui = (actionId: 'review.start' | 'review.new_round', requestId: string): ActionExecutorContext => {
        const target = actionId === 'review.start' ? { kind: 'session', sessionId: 'origin' } as const
          : { kind: 'machine', machineId: defaultWorkspace.machineId } as const;
        const account = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
          binding: { serverIdentityId: 'home', accountId, custodianAccountId: accountId,
            authentication: { kind: 'account', tokenEpoch: 0 }, machineId: defaultWorkspace.machineId, installationId: 'installation',
            requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
            target, admittedMachineRole: 'manage', actionId } });
        return { surface: 'ui', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: accountId,
          authority: 'present_user', callerPermissionMode: 'default', actionRequestId: requestId,
          actionCaller: { kind: 'host' }, defaultSessionId: 'origin', defaultSessionMachineId: defaultWorkspace.machineId,
          externalActionTarget: target,
          actionRequestAttributionV1: { requestRef: requestId, requester: { serverId: 'home', accountId },
            persona: { serverId: 'home', sessionId: 'origin' }, origin: null },
          externalActionExecutionAuthorization: { ...account, requesterAccountProjection: {
            accountId, serverId: 'home', accountEncryptionMode: 'plain',
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null,
              randomBytes: () => { throw new Error('Plain Account needs no keys'); } }),
            isCurrent: async () => true, readArtifact: async () => null,
          } },
        };
      };
      const startReview = (requestId: string, then: 'report' | 'fix') => h.executeAction('review.start', {
        sessionId: 'origin', cwd: directory, scope: 'repository', instructions: 'Review the repository.', then,
        sourceSession: { serverId: 'home', sessionId: 'origin' },
        reviewers: [{ kind: 'engine', engineId: deepSecEngine.engineId, connectedServices: null, options: { confirmedCostWarning: true,
          mode: 'repository_security_audit', preferredExecutablePath: join(bin, 'deepsec') },
          runnerAgentTarget: otherAgentTarget },
        { kind: 'engine', engineId: otherEngine }],
      }, { ...ui('review.start', requestId), ...(then === 'report' ? { signal: page.signal } : {}) });
      const result = await startReview('app-review-start', 'report');
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!result.ok) throw new Error('Review admission failed');
      const { run } = result.result as { run: { id: string } };
      const runRound = async (id: string, nativeSlot = 'step-1-reviewer-1') => {
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        await h.runRetained(id);
        const reviewer = h.store.list().find(row => row.runId === id && row.blockId === nativeSlot);
        expect(reviewer?.lifecycle, JSON.stringify({ reason: reviewer?.reason, failure: reviewer?.failureCause, output: reviewer?.result })).toBe('completed');
      };
      const startedSnapshot = h.openRetainedSnapshot(run.id);
      expect(startedSnapshot.approvedOperation).toBeUndefined();
      expect(startedSnapshot.inputs.reviewInput).not.toHaveProperty('reviewers.0.options.confirmedCostWarning');
      await runRound(run.id);
      const round = ReviewRoundBindingV1Schema.parse(startedSnapshot.inputs.reviewRound);
      expect((await h.readReview(round.reviewId))?.rounds).toEqual([expect.objectContaining({
        state: 'completed', reviewerIds: ['step-1-reviewer-1', 'step-1-reviewer-2'],
        runs: expect.arrayContaining([expect.objectContaining({ kind: 'workflow', runId: run.id })]),
      })]);
      expect(h.store.list().find(row => row.runId === run.id && row.blockId === 'step-1-reviewer-2'))
        .toMatchObject({ lifecycle: 'completed' });
      expect(approvalsCreate).not.toHaveBeenCalled();
      await assertSpawned();

      const next = await h.executeAction('review.new_round', { runId: run.id, costConsent: false },
        ui('review.new_round', 'app-review-next-round'));
      expect(next, JSON.stringify(next)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!next.ok) throw new Error('New Review round admission failed');
      const nextRunId = (next.result as { run: { id: string } }).run.id;
      const snapshot = h.openRetainedSnapshot(nextRunId);
      // Restore the required result binding written by the previous Review graph producer.
      const withLegacyRoundBinding = (definition: WorkflowDefinitionV1): WorkflowDefinitionV1 => ({
        ...definition,
        blocks: definition.blocks.map(block => block.kind === 'parallel' ? {
          ...block,
          branches: block.branches.map(branch => ({
            ...branch,
            blocks: branch.blocks.map(leaf => leaf.kind === 'action' && leaf.actionId === 'review.start' ? {
              ...leaf,
              input: { ...leaf.input, newRoundCostConsent: { kind: 'result',
                producer: { blockId: 'prepare', scope: { kind: 'outer', levels: 1 } }, path: ['newRoundCostConsent'] } },
            } : leaf),
          })),
        } : block),
      });
      h.retainSnapshot(nextRunId, { ...snapshot, definition: withLegacyRoundBinding(snapshot.definition),
        authoredDefinition: withLegacyRoundBinding(snapshot.authoredDefinition) });
      await runRound(nextRunId);
      expect(approvalsCreate).not.toHaveBeenCalled();
      await assertSpawned(2);
      expect(h.openRetainedSnapshot(nextRunId).inputs.previousRoundContext).not.toHaveProperty('costConsent');

      const changedReviewers = {
        'step-1-reviewer-1': { kind: 'engine', engineId: otherEngine },
        'step-1-reviewer-2': { kind: 'engine', engineId: deepSecEngine.engineId, connectedServices: null,
          options: { mode: 'repository_security_audit', preferredExecutablePath: join(bin, 'deepsec') }, runnerAgentTarget: otherAgentTarget },
      };
      const { reviewId: continuedReviewId } = ReviewRoundBindingV1Schema.parse(h.openRetainedSnapshot(run.id).inputs.reviewRound);
      const changed = await h.executeAction('review.new_round', { runId: nextRunId, continuedReviewId, costConsent: true, reviewers: changedReviewers },
        ui('review.new_round', 'app-review-changed-round'));
      expect(changed, JSON.stringify(changed)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!changed.ok) throw new Error('Changed Review round admission failed');
      const changedRunId = (changed.result as { run: { id: string } }).run.id;
      await runRound(changedRunId, 'step-1-reviewer-2');
      expect(approvalsCreate).not.toHaveBeenCalled();
      await assertSpawned(3);

      const another = await h.executeAction('review.new_round', { runId: changedRunId, continuedReviewId, reviewers: changedReviewers },
        ui('review.new_round', 'app-review-round-without-legacy-option'));
      expect(another, JSON.stringify(another)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!another.ok) throw new Error('Review round admission failed');
      const anotherRunId = (another.result as { run: { id: string } }).run.id;
      await runRound(anotherRunId, 'step-1-reviewer-2');
      expect(approvalsCreate).not.toHaveBeenCalled();
      await assertSpawned(4);

      const improve = await startReview('app-review-improve', 'fix');
      expect(improve, JSON.stringify(improve)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!improve.ok) throw new Error('Review Improve admission failed');
      const improveRunId = (improve.result as { run: { id: string } }).run.id;
      await runRound(improveRunId);
      expect(approvalsCreate).not.toHaveBeenCalled();
      await assertSpawned(5);
    });
  });

  it('supplies Project Review instructions to both native reviewers without storing them in Workflow progress', async () => {
    const projectKey = 'project-review';
    const artifactId = 'project-review-doc';
    const previousText = 'Leave findings like "Missing legacy guard".';
    const projectText = 'Leave findings like "Missing workspace guard".';
    const focus = 'Focus on the cache invalidation paths.';
    const docBodyReaders: Array<string | undefined> = [];
    await withAdmittedSessionRun({
      directOwner: true, machineRunOwner: true, machineId: defaultWorkspace.machineId, prepareAccountRoleOverrides: true,
      runtimePluginIds: ['happier.scm.backend.git'],
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false }, read: () => undefined,
      }),
      projectWorkspaces: ({ serverId, machineId, directory }) => [
        { id: 'review-checkout', serverId, machineId, rootPath: directory, projectKey, createdAtMs: 1 },
      ],
      projectRows: ({ serverId }) => {
        const key = { kind: 'project-organization', serverId, projectKey } as const;
        return [ProjectAccountRowV1Schema.parse({ key, revision: 1, content: { t: 'plain', v: {
          key, value: { promptStack: [{ id: 'review-instructions', ref: { kind: 'doc', artifactId },
            enabled: true, required: true, placement: 'system_append' }] },
        } } })];
      },
      registerArtifactHome(home, { accountId, token }) {
        let doc = { id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
          header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Review instructions' }),
          body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown: previousText, createdAtMs: 1, updatedAtMs: 1 }) }),
          dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const authorization = `Bearer ${token}`;
        home.get('/v1/artifacts', async request => artifactListResponse(request.url, []));
        home.get(`/v1/artifacts/${artifactId}`, async (request, reply) => request.headers.authorization === authorization
          ? doc : reply.code(401).send({ error: 'wrong_account' }));
        home.post('/v1/artifacts/read', async (request, reply) => {
          if (request.headers.authorization !== authorization) return reply.code(401).send({ error: 'wrong_account' });
          const result = artifactReadResponse(request.body, id => id === artifactId ? doc : null);
          const body = z.object({ artifactIds: z.array(z.string()), projection: z.string().optional() }).parse(request.body);
          if (body.projection !== 'headers' && body.artifactIds.includes(artifactId)) docBodyReaders.push(request.headers.authorization);
          return result.data;
        });
        home.post(`/v1/artifacts/${artifactId}`, async (request, reply) => {
          if (request.headers.authorization !== authorization) return reply.code(401).send({ error: 'wrong_account' });
          const mutation = ArtifactJsonUpdateHttpInputV1Schema.parse(request.body);
          if (mutation.expectedHeaderVersion !== doc.headerVersion || mutation.expectedBodyVersion !== doc.bodyVersion) {
            return { success: false, error: 'version-mismatch', currentHeaderVersion: doc.headerVersion, currentBodyVersion: doc.bodyVersion };
          }
          if (mutation.body === undefined) throw new Error('Expected the saved Review instruction body');
          doc = { ...doc, body: mutation.body, bodyVersion: doc.bodyVersion + 1,
            ...(mutation.header === undefined ? {} : { header: mutation.header, headerVersion: doc.headerVersion + 1 }),
            seq: doc.seq + 1, updatedAt: doc.updatedAt + 1 };
          return { success: true, headerVersion: doc.headerVersion, bodyVersion: doc.bodyVersion };
        });
      },
      async run(fixture) {
        const { accountId, serverId, machineId } = fixture.requesterWorkAttributionV1;
        const { directory, credentials, bridge } = fixture;
        if (!bridge) throw new Error('Missing native Machine Run host');
        const { promptLibraryStore: store } = createCliApprovalsArtifactStore({
          credentials, serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl,
        });
        const before = await readPromptDocInLibrary({ store, artifactId });
        expect(before).toMatchObject({ ok: true, markdown: previousText });
        if (!before.ok) throw new Error(before.errorCode);
        await expect(updatePromptDocInLibrary({ store, request: {
          artifactId, title: before.title, markdown: projectText, expectedRevision: before.revision,
        } })).resolves.toMatchObject({ ok: true, artifactId, revision: { bodyVersion: before.revision.bodyVersion + 1 } });
        docBodyReaders.length = 0;
        runGit(directory, ['init']);
        await writeFile(join(directory, 'example.ts'), 'export const value = 1;\n');
        const openedReviewers = new Map<string, string>();
        const sentReviewers = new Map<string, string>();
        fixture.nativeDetachedOpen.mockImplementation(async (request, context) => {
          if (request.kind !== 'create') throw new Error('Expected a new native reviewer');
          openedReviewers.set(context.scope.executionRunId, request.input.text);
          let publish: Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0] | undefined;
          return {
            watch(listener) { publish = listener; return { dispose() { publish = undefined; } }; },
            async send({ input, inputIds, delivery }) {
              sentReviewers.set(context.scope.executionRunId, input.text);
              publish?.({ kind: 'input-accepted', inputIds, delivery });
              publish?.({ kind: 'turn-start', turnId: delivery.turnId, startedBy: 'host' });
              publish?.({ kind: 'message-delta', turnId: delivery.turnId, channel: 'assistant',
                text: JSON.stringify({ reviewOutcome: 'complete', summary: 'Reviewed', overviewMarkdown: 'Reviewed.',
                  findings: [], questions: [], assumptions: [] }) });
              publish?.({ kind: 'turn-complete', turnId: delivery.turnId });
              return { status: 'admitted' };
            },
            async dispose() {},
          };
        });
        const native = createExecutionRunRpcActionDeps({ manager: bridge,
          context: { sessionId: null, cwd: directory, machineId, serverId, serverUrl: fixture.serverHttpBaseUrl,
            runtimeAccountId: accountId, readPromptCredentials: async () => credentials },
          isExecutionRunsEnabled: () => true,
          policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
        });
        const reviewer = buildBackendTargetKeyV2({ kind: 'agent', identity: fixture.agentIdentity });
        const h = harness({ accountId, serverId, projectDirectory: directory, additionalEngine: reviewer,
          requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
          actionAutomations: { select: async () => ({ status: 'ready', subjects: [], before: [], after: [] }), settle: async () => {} },
          nativeDetachedRuns: native, reviewCounts: { total: 0, needsDecision: 0 },
          observeNativeRun: async ({ runId, observation }, { signal }) => {
            await bridge.waitForTerminal(runId, { signal });
            const run = bridge.get(runId);
            if (!run) throw new Error(`Missing native reviewer Run ${runId}`);
            return readActionCompletionRunObservationV1({ run, latestToolResult: run.latestToolResult,
              structuredMeta: run.structuredMeta }, observation);
          } });
        const target = { kind: 'machine', machineId, project: { machineId, directory } } as const;
        const requestId = 'composed-project-review';
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
          binding: { serverIdentityId: serverId, accountId, custodianAccountId: accountId, machineId,
            installationId: fixture.requesterWorkAttributionV1.installationId, authentication: { kind: 'account', tokenEpoch: 0 },
            requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
            target, admittedMachineRole: 'manage', actionId: 'review.start' } });
        const result = await h.executeAction('review.start', {
          target: { kind: 'detached' }, cwd: directory, scope: 'repository', instructions: focus, then: 'report',
          reviewers: engineReviewers([reviewer, reviewer]),
        }, {
          surface: 'ui', serverId, serverIdentityId: serverId, runtimeAccountId: accountId, authority: 'present_user',
          callerPermissionMode: 'default', actionRequestId: requestId, actionCaller: { kind: 'host' },
          externalActionTarget: target,
          actionRequestAttributionV1: { requestRef: requestId, requester: { serverId, accountId },
            persona: { serverId, sessionId: fixture.session.sessionId }, origin: null },
          externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
            accountId, serverId, accountEncryptionMode: 'plain',
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null,
              randomBytes: () => { throw new Error('Plain Account needs no keys'); } }),
            isCurrent: async () => true, readArtifact: async () => null,
          } },
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created' } });
        if (!result.ok) throw new Error('Review admission failed');
        const { run } = result.result as { run: { id: string } };
        expect(JSON.stringify(h.openRetainedSnapshot(run.id))).not.toContain(projectText);
        const terminal = await h.runRetained(run.id);
        const rows = h.store.list().filter(row => row.runId === run.id);
        expect(terminal, JSON.stringify(rows)).toMatchObject({ state: 'succeeded' });
        const progress = await Promise.all(rows.map(row => h.store.readInvocationBindingRow(row.recordId)));
        expect(progress).toEqual(expect.arrayContaining([
          expect.objectContaining({ progress: expect.objectContaining({ invocationPath: expect.objectContaining({ blockId: 'step-1-reviewer-1' }) }) }),
          expect.objectContaining({ progress: expect.objectContaining({ invocationPath: expect.objectContaining({ blockId: 'step-1-reviewer-2' }) }) }),
        ]));
        expect(JSON.stringify(progress.map(row => row?.progress))).not.toContain(projectText);
        expect(rows.filter(row => row.blockId.startsWith('step-1-reviewer-')).map(row => row.lifecycle)).toEqual([
          'completed', 'completed',
        ]);
        expect(openedReviewers.size).toBe(2);
        expect([...sentReviewers.keys()].sort()).toEqual([...openedReviewers.keys()].sort());
        for (const prompt of [...openedReviewers.values(), ...sentReviewers.values()]) {
          expect(prompt).toContain(focus);
          expect(prompt).not.toContain(previousText);
          expect(prompt.split(projectText), prompt).toHaveLength(2);
          expect(prompt.indexOf(projectText)).toBeLessThan(prompt.indexOf(focus));
        }
        expect(docBodyReaders).toEqual([`Bearer ${credentials.token}`, `Bearer ${credentials.token}`]);
      },
    });
  });

  it('reopens only the Workflow reviewer that used the truncated transcript as partial', async () => {
    const transcript = vi.fn<NonNullable<ActionExecutorDeps['sessionTranscriptGet']>>(async ({ sessionId }) => ({
      ok: true, sessionId, items: [], nextCursor: null, hasMore: false,
      diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 1 },
    }));
    const h = harness({ sessionTranscriptGet: transcript });
    const result = await h.executeAction('review.start', {
      sessionId: 'origin', cwd: workspace.directory, scope: 'repository', instructions: 'Review the repository.',
      sourceSession: { serverId: 'home', sessionId: 'origin' },
      reviewers: [{ kind: 'engine', engineId: engine, includeSessionTranscript: true },
        { kind: 'engine', engineId: otherEngine }],
    }, { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'read-only',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' } });
    expect(result).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!result.ok) throw new Error('Review admission failed');
    const { run, reviewRound } = result.result as { run: { id: string }; reviewRound: { reviewId: string } };
    await expect(h.runRetained(run.id)).resolves.toMatchObject({ state: 'succeeded' });
    expect(transcript).toHaveBeenCalledTimes(1);
    expect((await h.readReview(reviewRound.reviewId))?.rounds[0]?.reviewerOutcomes).toMatchObject([
      { reviewerId: 'step-1-reviewer-1', outcome: 'partial' },
      { reviewerId: 'step-1-reviewer-2', outcome: 'completed' },
    ]);
  });

  it('runs a Review Workflow again in a fresh round and preserves settled evidence', async () => {
    const published: { roundOrdinal: number; summary: string }[] = [];
    let answer: unknown = 'not a review';
    const setFinding = (summary: string) => {
      answer = { reviewOutcome: 'complete', summary, overviewMarkdown: summary, questions: [], assumptions: [],
        findings: [{ id: 'input', title: summary, summary, severity: 'high',
          category: 'correctness', filePath: 'a.ts', startLine: 1 }] };
    };
    const sessionId = 'c123456789012345678901234';
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
      if (url.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
          updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
      }
      if (url.endsWith(`/v2/sessions/${sessionId}`)) {
        return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, active: true,
          encryptionMode: 'plain', machineId: workspace.machineId, metadata: JSON.stringify({ machineId: workspace.machineId }) }) } };
      }
      throw new Error(`Unexpected Session wire read: ${url}`);
    });
    onTestFinished(() => { get.mockRestore(); });
    const transcript = vi.fn<NonNullable<ActionExecutorDeps['sessionTranscriptGet']>>(async ({ sessionId: sourceId }) => ({
      ok: true, sessionId: sourceId, items: [{ id: 'source-reply', semanticRole: 'assistant', role: 'assistant',
        kind: 'message', createdAt: 1, text: `OMITTED FIRST ${'x'.repeat(MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES)} RETAINED TAIL` }],
      nextCursor: null, hasMore: false,
      diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 },
    }));
    const h = harness({ freshSessionId: sessionId, sessionTranscriptGet: transcript,
      session: () => answer,
      commentWrite: async (_actionId, input) => {
        const finding = input as { reviewId: string; body: string; appearance: { roundOrdinal: number } };
        published.push({ roundOrdinal: finding.appearance.roundOrdinal, summary: finding.body });
        const id = `finding-${finding.appearance.roundOrdinal}`;
        return { comment: ReviewCommentV1Schema.parse({ v: 1, id, accountId: 'account', reviewId: finding.reviewId,
          workspace: { machineId: workspace.machineId, path: workspace.directory }, sessionId,
          body: finding.body, bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: id, transitions: [],
          anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
          author: { kind: 'workflow', runId: 'publisher' }, state: 'proposed', serverRevision: 1, createdAt: 1, updatedAt: 1 }) };
      },
    });
    const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'read-only',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' },
    } as const;
    const start = await h.executeAction('review.start', {
      sessionId: 'origin', cwd: workspace.directory, scope: 'repository', instructions: 'Review this repository read-only.',
      sourceSession: { serverId: 'home', sessionId: 'origin' },
      reviewers: [{ kind: 'model', includeSessionTranscript: true, launch: { executionTarget: { serverId: 'home', machineId: workspace.machineId },
        directory: { kind: 'path', path: workspace.directory }, agentTarget, permissionMode: 'read-only' } }],
    }, ui);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!start.ok) throw new Error('Review admission failed');
    const { run: initialRun, reviewRound } = start.result as { run: { id: string }; reviewRound: { reviewId: string } };
    const { reviewId } = reviewRound;
    const runAgain = async (from: string, runId: string, swapReviewer = false) => {
      const accepted = h.openRetainedSnapshot(from);
      const { source, inputs, executionTarget, roleOverrides, metadata } = prepareWorkflowRunStartV1({
        definition: accepted.authoredDefinition, acceptedContext: accepted, replay: { runId: from,
          ...(swapReviewer ? { agentOverride: { sourceKey: '$root', blockId: 'step-1-reviewer-1', agentTarget: otherAgentTarget } } : {}) },
      });
      const repeated = await h.executeAction('workflow.run.start', {
        runId, source, inputs, executionTarget, roleOverrides, metadata,
      }, { ...ui, externalActionTarget: { kind: 'machine', machineId: workspace.machineId } });
      expect(repeated, JSON.stringify(repeated)).toMatchObject({ ok: true, result: { admission: 'created', run: { id: runId } } });
      const replay = h.openRetainedSnapshot(runId);
      expect(replay.inputs.previousRoundContext).toMatchObject({ runId: from });
      // The in-memory checkpoint belongs to one Run. Keep old invocation rows available to replay admission.
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
      const outcome = await h.runRetained(runId);
      expect(outcome, JSON.stringify({ outcome, failures: h.store.list()
        .filter(row => row.runId === runId && row.lifecycle === 'failed').map(({ blockId, reason, failureCause }) => ({ blockId, reason, failureCause })) }))
        .toMatchObject({ state: 'succeeded' });
      return (await h.readReview(reviewId))?.rounds;
    };

    await h.runRetained(initialRun.id);
    const failed = (await h.readReview(reviewId))?.rounds[0];
    expect(failed).toMatchObject({ ordinal: 1, state: 'failed' });
    expect(h.sessionInputs, JSON.stringify(h.store.list().filter(row => row.blockId === 'step-1-reviewer-1').map(({ reason, failureCause }) => ({ reason, failureCause }))))
      .toMatchObject([{ sessionId, stepId: 'step-1-reviewer-1' }]);
    expect(JSON.stringify(h.store.list())).toContain('invalid_output');
    expect(published).toEqual([]);

    setFinding('Check the input bounds.');
    const secondRunId = '00000000-0000-4000-8000-000000000bef';
    const second = await runAgain(initialRun.id, secondRunId);
    expect(h.sessionInputs[1]?.text).toContain('RETAINED TAIL');
    expect(h.sessionInputs[1]?.text).not.toContain('OMITTED FIRST');
    expect(second).toMatchObject([{ ordinal: 1, state: 'failed' }, { ordinal: 2, state: 'partial',
      reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'partial' }] }]);
    expect(second?.[0]).toEqual(failed);
    expect(published).toEqual([{ roundOrdinal: 2, summary: expect.stringContaining('Check the input bounds.') }]);

    setFinding('Handle the empty input.');
    const third = await runAgain(secondRunId, '00000000-0000-4000-8000-000000000bf0', true);
    expect(third).toMatchObject([{ ordinal: 1, state: 'failed' }, { ordinal: 2, state: 'partial' },
      { ordinal: 3, state: 'partial', reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'partial' }] }]);
    expect(transcript).toHaveBeenCalledTimes(1);
    expect(third?.slice(0, 2)).toEqual(second);
    expect(published[1]).toEqual({ roundOrdinal: 3, summary: expect.stringContaining('Handle the empty input.') });
  });

  it.each([
    { ending: 'after stopping only its existing Session reviewer', stop: 'session' },
    { ending: 'after stopping only its newly launched Agent reviewer', stop: 'model' },
  ] as const)('reopens a partial Review $ending', async ({ stop }) => {
    const interruptedReviewerStarted = Promise.withResolvers<void>();
    const survivorStarted = Promise.withResolvers<void>();
    const stopReviewer = Promise.withResolvers<void>();
    const finishSurvivor = Promise.withResolvers<void>();
    const savedComments: ReviewCommentV1[] = [];
    const h = harness({
      ...(stop === 'model' ? { freshSessionId: 'stopped-reviewer' } : {}),
      reviewCounts: () => ({ total: savedComments.length, needsDecision: savedComments.length }),
      comments: () => savedComments,
      reply: sessionId => sessionId === 'stopped-reviewer' ? { kind: 'cancelled' }
        : { kind: 'answer', result: { sessionId, messageId: 'finding-reply' } },
      session: async reviewerId => {
        if (reviewerId === 'step-1-reviewer-1') {
          interruptedReviewerStarted.resolve();
          await stopReviewer.promise;
        } else {
          survivorStarted.resolve();
          await finishSurvivor.promise;
        }
        return { reviewOutcome: 'complete', summary: 'One defect', overviewMarkdown: 'One defect.',
          findings: [{ id: 'input', title: 'Unchecked input', summary: 'Validate before reading.', severity: 'high',
            category: 'correctness', filePath: 'a.ts', startLine: 1 }], questions: [], assumptions: [] };
      },
      commentWrite: async (actionId, input) => {
        expect(actionId).toBe('reviews.comments.create');
        const request = ReviewCommentCreateRequestV1Schema.parse(input);
        expect(request).toMatchObject({ reviewId: 'review', sessionId: 'reporting-reviewer',
          appearance: { roundOrdinal: 1, reviewerId: 'step-1-reviewer-2' } });
        const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'surviving-finding', accountId: 'account', reviewId: 'review',
          sessionId: 'reporting-reviewer', findingIdentity: 'b'.repeat(64), workspace: { machineId: 'machine', path: '/repo' },
          body: request.body, bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: 'surviving-finding', transitions: [],
          anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
          author: { kind: 'workflow', runId: 'builtin-run' }, state: 'proposed', serverRevision: 1, createdAt: 1, updatedAt: 1 });
        savedComments.push(comment);
        return { comment };
      },
    });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [
      stop === 'model'
        ? { kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: 'machine' },
          directory: { kind: 'path', path: '/repo' }, agentTarget, permissionMode: 'yolo' } }
        : { kind: 'session', session: { serverId: 'home', sessionId: 'stopped-reviewer' } },
      { kind: 'session', session: { serverId: 'home', sessionId: 'reporting-reviewer' } },
    ], instructions: 'Review independently' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = h.run(composed.definition, composed.inputs);
    try {
      const bothStarted = Promise.all([interruptedReviewerStarted.promise, survivorStarted.promise]).then(() => true);
      expect(await Promise.race([bothStarted, run.then(() => false)])).toBe(true);
      stopReviewer.resolve();
      await vi.waitFor(() => expect(h.store.list().find(row => row.blockId === 'step-1-reviewer-1'))
        .toMatchObject({ lifecycle: 'completed' }));
    } finally {
      // The native turn observer reports cancellation after the individual reviewer stops.
      stopReviewer.resolve();
      finishSurvivor.resolve();
    }
    expect(await run).toMatchObject({ state: 'succeeded', finalOutput: binding });
    const reopened = (await h.readReview(binding.reviewId))?.rounds[0];
    expect(reopened).toMatchObject({ state: 'partial', reviewerOutcomes: [
      { reviewerId: 'step-1-reviewer-1', outcome: 'cancelled', reason: { run: 'cancelled' } },
      { reviewerId: 'step-1-reviewer-2', outcome: 'completed' },
    ] });
    expect(reopened?.reviewerOutcomes?.[0]?.reason).not.toHaveProperty('errorCode');
    await expect(h.executeAction('review.get', { reviewId: binding.reviewId }, { surface: 'ui' })).resolves.toMatchObject({
      ok: true, result: { review: { state: 'partial', counts: { total: 1 } } },
    });
    await expect(h.executeAction('reviews.comments.list', { reviewId: binding.reviewId }, { surface: 'ui' })).resolves.toMatchObject({
      ok: true, result: { items: [{ id: 'surviving-finding', body: expect.stringContaining('Validate before reading.'),
        sessionId: 'reporting-reviewer' }] },
    });
  });
  it('skips Fix when every reviewer stops despite a retained accepted finding', async () => {
    const acceptedFinding = ReviewCommentV1Schema.parse({ v: 1, id: 'accepted', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64),
      workspace: { machineId: 'machine', path: '/repo' }, body: 'Accepted defect from the previous round', bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'accepted', transitions: [],
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'previous-run' }, state: 'open', reviewTriageStatus: 'accept',
      serverRevision: 3, createdAt: 1, updatedAt: 1 });
    const h = harness({
      reviewCounts: { total: 1, needsDecision: 0 }, comments: () => [acceptedFinding],
      reply: () => ({ kind: 'cancelled' }),
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'review.apply': ['agent'], 'session.message.send': ['agent'] } }),
    });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [
      { kind: 'session', session: { serverId: 'home', sessionId: 'first-reviewer' } },
      { kind: 'session', session: { serverId: 'home', sessionId: 'second-reviewer' } },
    ], sessionId: 'origin', instructions: 'Check the previous round', then: 'fix' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    expect(await h.run(composed.definition, composed.inputs)).toMatchObject({ state: 'succeeded',
      finalOutput: { review: { state: 'cancelled', counts: { total: 1, needsDecision: 0 } } } });
    expect((await h.readReview(binding.reviewId))?.rounds[0]?.state).toBe('cancelled');
    expect(h.sentMessages).toEqual([]);
  });
  it('returns the current human verdict from the canonical aggregate without another review pass', async () => {
    const principal = { kind: 'account' as const, accountId: 'account' };
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 }, reviewRequests: [
      { id: 'request', roundOrdinal: 1, principal, required: true, needsAccess: false },
    ], reviewVerdicts: [{ accountId: 'account', roundOrdinal: 1, verdict: 'request_changes', submittedAt: 2, revision: 1 }] });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'person', principal, required: true }],
      instructions: 'Please review these changes' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    await expect(h.run(composed.definition, composed.inputs)).resolves.toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect(h.launches).toEqual([]);
    expect(h.aggregateReads).toEqual([]);
    await expect(h.executeAction('review.get', { reviewId: binding.reviewId }, { surface: 'ui' })).resolves.toMatchObject({
      ok: true, result: { review: { state: 'completed' }, human: { verdicts: [{ verdict: 'request_changes', revision: 1 }],
        needsYou: { needsYou: false, requestedVerdict: false } } },
    });
    expect(h.events).not.toContain('check');
  });
  it('retains a failed Session reviewer cause beside a successful engine reviewer', async () => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 },
      reply: () => ({ kind: 'failed', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
        source: 'agent_session_error', occurredAt: 1, code: 'agent_cli_not_ready',
        failureCause: { phase: 'client_start', failureReason: 'unknown', code: 'agent_cli_not_ready', retryable: false } } }) });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [
      { kind: 'session', session: { serverId: 'home', sessionId: 'selected-reviewer' } },
      { kind: 'engine', engineId: engine },
    ], instructions: 'Review independently' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    expect(await h.run(composed.definition, composed.inputs)).toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state: 'partial', reviewerOutcomes: [
      { reviewerId: 'step-1-reviewer-1', outcome: 'failed', reason: { errorCode: 'agent_cli_not_ready',
        runtimeIssue: { source: 'agent_session_error', code: 'agent_cli_not_ready' } } },
      { reviewerId: 'step-1-reviewer-2', outcome: 'completed' },
    ] });
  });
  it.each([false, true])('sends one explicit Fix request from persisted acceptance (one reviewer refused: %s)', async (reviewerRefused) => {
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'accepted', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64),
      workspace: { machineId: 'machine', path: '/repo' }, body: 'Accepted defect', bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'accepted', transitions: [],
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'open', reviewTriageStatus: 'accept',
      serverRevision: 3, createdAt: 1, updatedAt: 1 });
    const undecided = ReviewCommentV1Schema.parse({ ...comment, id: 'undecided', threadId: 'undecided',
      findingIdentity: 'b'.repeat(64), body: 'Undecided finding', reviewTriageStatus: undefined });
    const h = harness({ requireReviewWorkflowReadProof: true, ...(reviewerRefused ? { reviewerProvisioningRefusal: 'first' } : {}),
      reviewCounts: { total: 2, needsDecision: 1 }, comments: () => [comment, undecided],
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'review.apply': ['agent'], 'session.message.send': ['agent'] } }) });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine },
      ...(reviewerRefused ? [{ kind: 'engine', engineId: otherEngine }] : [])],
      sessionId: 'origin', instructions: 'Review once', then: 'fix' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = await h.run(composed.definition, composed.inputs);
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded',
      finalOutput: { review: { state: reviewerRefused ? 'partial' : 'completed', counts: { total: 2, needsDecision: 1 } } } });
    if (reviewerRefused) expect((await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes).toMatchObject([
      { reviewerId: 'step-1-reviewer-1', outcome: 'failed', reason: { run: 'launch_failed', errorCode: 'connected_service_run_materialization_blocked' } },
      { reviewerId: 'step-1-reviewer-2', outcome: 'completed' },
    ]);
    expect(h.sentMessages).toEqual([{ sessionId: 'origin', message: expect.stringContaining('Accepted defect') }]);
    expect(h.sentMessages[0]?.message).not.toContain('Undecided finding');
    // The Session that fixes may edit; a Session its person keeps read-only refuses the message instead.
    expect(h.sentPermissions).toEqual(['default']);
    const settleFix = (currentSessionPermissionCeiling: string) => settleSessionInputRequestV2({ currentSessionPermissionCeiling,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
      request: SessionInputRequestV2Schema.parse({ v: 2, producer: 'workflow', caller: { kind: 'host' },
        workflow: { purpose: 'invocation', runId: 'builtin-run', invocationRecordId: 'fix' },
        permission: { requestedPermissionCeiling: h.sentPermissions[0] } }) }).permission.admittedPermissionCeiling;
    expect(settleFix('default')).toBe('default');
    expect(() => settleFix('read-only')).toThrow('permission_escalation_denied');
    expect(h.launches.filter(({ request }) => request.intent === 'review').map(({ request }) => request.permissionMode))
      .toEqual(reviewerRefused ? ['read_only', 'read_only'] : ['read_only']);
    expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(reviewerRefused ? 2 : 1);
    expect(h.commentReads).toEqual([{ actionId: 'reviews.comments.list' }]);
    expect(h.aggregateReads).toEqual(['review']);
    expect(h.events).not.toContain('check');
  });
  it('fails the Fix and its Run with the refusal of the Session', async () => {
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'accepted', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64),
      workspace: { machineId: 'machine', path: '/repo' }, body: 'Accepted defect', bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'accepted', transitions: [],
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'open', reviewTriageStatus: 'accept',
      serverRevision: 3, createdAt: 1, updatedAt: 1 });
    const messageRefusal = 'session_input_permission_ceiling_rejected';
    const h = harness({ messageRefusal, reviewCounts: { total: 1, needsDecision: 0 }, comments: () => [comment],
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'review.apply': ['agent'], 'session.message.send': ['agent'] } }) });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine }],
      sessionId: 'origin', instructions: 'Review once', then: 'fix' });
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, await h.admitReview(reviewInput));
    expect(await h.run(composed.definition, composed.inputs)).toMatchObject({ state: 'interrupted', reason: messageRefusal });
    expect(h.sentMessages).toHaveLength(1);
    expect(h.store.list().find(row => row.blockId === 'fix')).toMatchObject({ lifecycle: 'failed',
      reason: messageRefusal });
  });
  it.each([
    { decision: 'undecided', requireApproval: false },
    { decision: 'undecided', requireApproval: true },
    { decision: 'ignored', requireApproval: false },
  ])('finishes Fix without asking or sending with only a $decision finding (Ask: $requireApproval)', async ({ decision, requireApproval }) => {
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'nit', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64),
      workspace: { machineId: 'machine', path: '/repo' }, body: 'Rename the helper', bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'nit', transitions: [],
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'open',
      ...(decision === 'ignored' ? { reviewTriageStatus: 'reject' } : {}),
      serverRevision: 3, createdAt: 1, updatedAt: 1 });
    const h = harness({ reviewCounts: { total: 1, needsDecision: decision === 'undecided' ? 1 : 0 }, comments: () => [comment],
      ...(requireApproval ? { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        actions: { 'review.apply': { approvalRequiredSurfaces: ['agent'] } } }) } : {}) });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine }],
      sessionId: 'origin', instructions: 'Review once', then: 'fix' });
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, await h.admitReview(reviewInput));
    await expect(h.run(composed.definition, composed.inputs)).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { review: { counts: { total: 1, needsDecision: decision === 'undecided' ? 1 : 0 } } },
    });
    expect(h.sentMessages).toEqual([]);
  });
  it.each([
    { name: 'parent default', supplied: undefined, target: 'parent-session' },
    { name: 'supplied Session', supplied: { destination: { serverId: 'home', sessionId: 'supplied-session' } }, target: 'supplied-session' },
  ])('runs a child in the Session selected by the $name', async ({ supplied, target }) => {
    const h = harness({ session: () => 'Report delivered' });
    const childRef = 'plugin:external.workflow/write-report';
    const child = WorkflowDefinitionV1Schema.parse({ version: 1,
      inputs: [{ name: 'destination', valueType: 'json', required: false, inputType: { hostType: 'session' },
        default: { serverId: 'home', sessionId: 'child-session' } }],
      defaults: { agentTarget, conversation: { kind: 'input', name: 'destination' } },
      blocks: [{ kind: 'step', id: 'report', document: { text: 'Write the report', references: [], attachments: [] },
        input: [], result: { kind: 'text' } }],
    });
    const parent = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [{
      name: 'route', valueType: 'json', required: false,
      default: { destination: { serverId: 'home', sessionId: 'parent-session' } },
    }], blocks: [{ kind: 'workflow', id: 'child', workflowRef: childRef,
      input: { destination: { kind: 'input', name: 'route', path: ['destination'] } } }] });
    const snapshot = await accepted(parent, supplied === undefined ? {} : { route: supplied }, true, false, {
      admission: { kind: 'user' },
      effects: { readWorkflowDefinition: async () => ({ sourceKey: childRef, definition: child }) },
    });
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'succeeded' });
    expect(h.sessionTargets).toEqual([target]);
  });

  it('runs admitted Review on its Machine and verifies in the selected reviewSession', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }, { verdict: 'converged' }], session: (id) => {
      expect(id).toBe('verify'); return 'verified';
    } });
    expect(await h.run(historicalReview(), {
      reviewers: engineReviewers([engine]), reviewSession: { serverId: 'home', sessionId: 'review-target' },
    })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    // c3fdd1c57c1 keeps Workflow Review on the admitted Machine while the
    // accepted Session binding remains its scope and verification destination.
    const reviews = h.launches.filter(({ request }) => request.intent === 'review');
    expect(reviews, JSON.stringify(h.store.list())).toHaveLength(2);
    for (const review of reviews) expect(review).toMatchObject({ sessionId: null,
      options: { targetMachineId: 'machine', workflowScope: { sessions: [{ serverId: 'home', sessionId: 'review-target' }] } },
    });
    expect(h.reviewReads).toEqual([]);
    expect(h.sessionTargets).toEqual(['review-target']);
  });
  it('resolves the admitted reviewSession once through comment transport', async () => {
    let accessObservations = 0;
    const h = harness({ reviewSessionAccess: observation => {
      accessObservations = observation;
      return observation === 1;
    } });
    const definition: WorkflowDefinitionV1 = { version: 1, defaults: {},
      inputs: [{ name: 'reviewSession', valueType: 'json', required: true, inputType: { hostType: 'session' } }],
      blocks: [{ kind: 'action', id: 'read', actionId: 'reviews.comments.list',
        input: { sessionId: { kind: 'input', name: 'reviewSession', path: ['sessionId'] } } }] };
    await expect(h.run(definition, { reviewSession: { serverId: 'home', sessionId: 'review-target' } }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(h.launches).toEqual([]);
    expect(h.reviewReads).toEqual(['review-target']);
    expect(h.sessionTargets).toEqual([]);
    expect(accessObservations).toBe(1);
  });
  it.each(['raw', 'fenced'])('checks first with %s Judge output, continues only from round two, completes the origin goal, and returns its recorded stop arm', async (encoding) => {
    const h = harness({ checks: [{ verdict: 'progress' }, { verdict: 'done' }],
      rawAgentOutput: (value) => encoding === 'fenced' ? `\`\`\`json\n${JSON.stringify(value)}\n\`\`\`` : JSON.stringify(value) });
    expect(await h.run(builtin('keep-going'))).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.events).toEqual(['check', 'continue', 'check']);
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }]);
  });
  const goalConditions = [
    { id: 'checkout-tests', name: 'Checkout tests', kind: 'qualitative', words: 'All checkout tests pass.', mustStay: false, proof: 'self' },
    { id: 'payments', name: 'Payments', kind: 'qualitative', words: 'Payments still work.', mustStay: true, proof: 'self' },
  ] satisfies NonNullable<SessionGoalSetRequestV1['conditions']>;
  function expectNativeGoalStanding(saved: SessionWorkStateV1 | null, checked: SessionWorkStateItemV1 | undefined) {
    const goal = saved?.items[0];
    if (!saved || !goal || !checked?.revision) throw new Error('Expected the saved Goal and its checked revision');
    const nativeGoal = { ...goal, origin: 'vendor' } as const;
    const completedAt = saved.updatedAt + 1;
    const metadata = mergeSessionWorkStateMetadataV1({
      metadata: { sessionWorkStateV1: { ...saved, items: [nativeGoal] } },
      nextOwned: { ...saved, updatedAt: completedAt,
        items: [{ ...nativeGoal, status: 'complete', completedAt, updatedAt: completedAt }],
      },
    });
    expect(metadata.sessionWorkStateV1.items[0]).toMatchObject({ status: 'active', providerStatus: 'complete' });
    const answers = checked.conditionAnswers?.filter(answer => 'invocation' in answer) ?? [];
    const reopened = writeSessionGoalCheckAnswersV1(metadata, { goalId: goal.id, revision: checked.revision, answers }, completedAt + 1);
    expect(reopened).toMatchObject({ ok: true, current: true, workState: { items: [{
      status: checked.status, providerStatus: 'complete', conditionAnswers: answers,
    }] } });
  }

  it.each(['not_met', 'not_known', 'met'] as const)('settles managed and native Goal conditions with %s evidence', async verdict => {
    const conditionAnswers = [
      { conditionId: 'checkout-tests', verdict: 'met', reason: 'All four checkout tests passed.' },
      { conditionId: 'payments', verdict, reason: verdict === 'not_known' ? 'Payment tests were unavailable.' : 'The payment tests returned a result.' },
    ];
    const h = harness({
      happierGoal: true, goalConditions,
      checks: [{ verdict: 'done', conditionAnswers }],
      rawAgentOutput: value => JSON.stringify(value),
    });
    const saved = SessionGoalGetResponseV1Schema.parse(await h.saveGoal({
      objective: 'Finish the objective', conditions: goalConditions,
    })).workState;
    const run = await h.run(builtin('keep-going'), { maxRounds: 1 });
    const check = h.store.list().find(row => row.blockId === 'check' && row.lifecycle === 'completed');
    expect(check?.input?.input).toContainEqual(expect.objectContaining({
      goal: expect.objectContaining({ conditions: goalConditions }),
    }));
    expect(check?.result).toMatchObject({ conditionAnswers });
    expect(h.events).toEqual(['check']);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: verdict === 'met' ? 'complete' : 'active',
      conditionAnswers: conditionAnswers.map(answer => ({
        ...answer, revision: goal?.revision, invocation: {
          runId: check?.runId, invocationRecordId: check?.recordId, invocationAttempt: String(check?.attempt),
        },
      })),
    });
    expectNativeGoalStanding(saved, goal);
    expect(h.goals).toHaveLength(verdict === 'met' ? 1 : 0);
    expect(h.goalReceiptWrites).toBe(1);
    expect(run).toMatchObject({ state: 'succeeded', finalOutput: verdict === 'met'
      ? { kind: 'stop_condition', arm: 0 } : { kind: 'exhausted', rounds: 1 } });
  });

  it('keeps going until the Review its Goal names holds too, whatever the check says', async () => {
    const round = { reviewId: 'review', roundOrdinal: 1 };
    const reviewed = { id: 'reviewed', name: 'Reviewed', kind: 'qualitative', words: 'The Review is clear.', mustStay: true,
      proof: 'independent', source: { kind: 'review', round } } as const;
    const conditions = [goalConditions[0]!, reviewed];
    const source = { kind: 'pullRequest' as const, locator: { providerId: 'github', repository: 'acme/repo', number: 7, headOid: 'head' } };
    const reviewRound = (facts: Readonly<{ changesRequested: boolean }>): Awaited<ReturnType<ReadGoalReviewRound>> => ({
      address: round, admitted: true, subject: { source }, record: { reviewId: round.reviewId, rounds: [{ ordinal: 1, state: 'completed',
        reviewedHead: 'head', reviewerOutcomes: [], comparisonId: 'a'.repeat(64), comparisonCapture: {
          target: { kind: 'machine', machineId: 'machine' }, input: { cwd: '/repo', comparisonId: 'a'.repeat(64), source } } }] },
      facts: { roundOrdinal: 1, requiredRepliesSettled: true, hasOpenFinding: false, ...facts } });
    const readGoalReviewRound = vi.fn<ReadGoalReviewRound>()
      .mockResolvedValueOnce({ address: round, admitted: false, reason: 'permission_denied' })
      .mockResolvedValueOnce(reviewRound({ changesRequested: true }))
      .mockResolvedValue(reviewRound({ changesRequested: false }));
    // The Agent that checks claims the Review as well. Its word never counts for it.
    const check = { verdict: 'done', conditionAnswers: conditions.map(({ id }) => ({ conditionId: id, verdict: 'met', reason: 'Looks good.' })) };
    const publish = vi.fn<(batch: SessionGoalCheckBatchV1) => void>();
    const h = harness({ happierGoal: true, goalConditions: conditions, checks: [check, check, check],
      rawAgentOutput: value => JSON.stringify(value), beforeGoalCheckPublish: publish, readGoalReviewRound });
    await expect(h.run(builtin('keep-going'), { maxRounds: 4 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 },
    });
    expect(h.events).toEqual(['check', 'continue', 'check', 'continue', 'check']);
    expect(publish.mock.calls.map(([batch]) => batch.metReviewConditionIds)).toEqual([undefined, undefined, [reviewed.id]]);
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }]);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'complete', conditions, conditionAnswers: [{ conditionId: goalConditions[0]!.id }] });
    // Only the round is read again; what it said is never kept as an answer.
    expect(goal?.conditionAnswers).toHaveLength(1);
  });

  it('retains the paid Goal check as progress when publication fails and publishes the next round', async () => {
    const condition = goalConditions[0]!;
    const conditionAnswers = [{ conditionId: condition.id, verdict: 'met', reason: 'The tests passed.' }];
    const check = { verdict: 'done', conditionAnswers };
    const publish = vi.fn<(batch: SessionGoalCheckBatchV1) => void>()
      .mockImplementationOnce(() => { throw new Error('Home unavailable'); });
    const h = harness({ happierGoal: true, goalConditions: [condition], checks: [check, check],
      rawAgentOutput: value => JSON.stringify(value), beforeGoalCheckPublish: publish });

    await expect(h.run(builtin('keep-going'), { maxRounds: 2 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 },
    });
    const completed = h.store.list().filter(row => row.blockId === 'check' && row.lifecycle === 'completed');
    expect(completed.map(row => row.result)).toEqual([
      { verdict: 'progress', conditionAnswers }, { verdict: 'done', conditionAnswers },
    ]);
    expect(h.events).toEqual(['check', 'continue', 'check']);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(h.goalReceiptWrites).toBe(1);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'complete', conditionAnswers: [{
      conditionId: condition.id, invocation: { invocationRecordId: completed[1]?.recordId },
    }] });
  });

  it('ends without another round when a person says the last condition holds while the check works', async () => {
    const looked = { ...goalConditions[1]!, id: 'looked', proof: 'person' as const };
    const conditionAnswers = [{ conditionId: goalConditions[0]!.id, verdict: 'met', reason: 'The tests passed.' }];
    let rounds = 0;
    const h: ReturnType<typeof harness> = harness({ happierGoal: true, goalConditions: [goalConditions[0]!, looked],
      checks: [{ verdict: 'progress', conditionAnswers }, { verdict: 'progress', conditionAnswers }],
      rawAgentOutput: value => JSON.stringify(value),
      beforeGoalCheckPublish: async batch => {
        rounds += 1;
        if (rounds === 1) return;
        const answered = await h.saveGoal({ conditionAnswer: { conditionId: looked.id, revision: batch.revision, answer: 'yes' } });
        expect(SessionGoalGetResponseV1Schema.parse(answered).workState?.items[0]?.status).toBe('complete');
      } });
    await expect(h.run(builtin('keep-going'), { maxRounds: 4 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 },
    });
    expect(h.events).toEqual(['check', 'continue', 'check']);
    expect(SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0]).toMatchObject({ status: 'complete' });
  });

  it('retains the paid independent Goal check as uncertain when publication fails', async () => {
    const condition = { ...goalConditions[0]!, proof: 'independent' as const };
    const conditionAnswers = [{ conditionId: condition.id, verdict: 'met', reason: 'The tests passed.' }];
    const h = harness({ happierGoal: true, goalConditions: [condition], opinion: 'agree',
      checks: [{ verdict: 'done', conditionAnswers }], rawAgentOutput: value => JSON.stringify(value),
      beforeGoalCheckPublish: () => { throw new Error('Home unavailable'); } });

    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 1 },
    });
    expect(h.store.list().find(row => row.blockId === 'second-opinion' && row.lifecycle === 'completed')?.result)
      .toMatchObject({ verdict: 'uncertain' });
    expect(h.events).toEqual(['check', 'second-opinion']);
    expect(h.goalReceiptWrites).toBe(0);
  });

  it('replays the same Goal receipt once in storage after a daemon restart before the check commits', async () => {
    const condition = goalConditions[0]!;
    const conditionAnswers = [{ conditionId: condition.id, verdict: 'met', reason: 'The tests passed.' }];
    const publish = vi.fn<(batch: SessionGoalCheckBatchV1) => void>();
    let interrupted = false;
    const h = harness({ happierGoal: true, goalConditions: [condition], checks: [{ verdict: 'done', conditionAnswers }],
      rawAgentOutput: value => JSON.stringify(value), beforeGoalCheckPublish: publish,
      beforeInvocationCommit: fact => {
        if (!interrupted && fact.lifecycle === 'completed' && publish.mock.calls.length === 1) {
          interrupted = true;
          throw new WorkflowRuntimeInterruption();
        }
      } });

    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).rejects.toThrow('runtime_interrupted');
    const row = h.store.list().find(invocation => invocation.blockId === 'check');
    expect(row?.lifecycle).toBe('running');
    const address = { runId: row?.runId, invocationRecordId: row?.recordId, invocationAttempt: String(row?.attempt) };
    const before = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(before).toMatchObject({ status: 'active', conditionAnswers: [{ conditionId: condition.id, invocation: address }] });

    await expect(h.runRetained('builtin-run')).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 },
    });
    expect(publish.mock.calls.map(([batch]) => batch.answers[0]?.invocation)).toEqual([address, address]);
    const after = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(after?.conditionAnswers).toEqual(before?.conditionAnswers);
    expect(after?.conditionHistory ?? []).toEqual([]);
    expect(h.goalReceiptWrites).toBe(1);
    expect(h.events).toEqual(['check']);
  });

  it('refuses inline copies of Keep going as a Goal evidence producer', async () => {
    const condition = goalConditions[0]!;
    const h = harness({ happierGoal: true, goalConditions: [condition], checks: [{
      verdict: 'done', conditionAnswers: [{ conditionId: condition.id, verdict: 'met', reason: 'Everything passed.' }],
    }], rawAgentOutput: value => JSON.stringify(value) });
    await expect(h.run({ ...builtin('keep-going') }, { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'active' });
    expect(goal?.kind === 'goal' && goal.conditionAnswers).toBeUndefined();
    expect(h.goalReceiptWrites).toBe(0);
  });

  const latencyCondition = (id: string, command?: string) => ({
    id, name: id, kind: 'measure', measure: 'p95', subject: id, comparator: 'lt', target: '2', unit: 's',
    precision: 1, proof: 'self', mustStay: false,
    ...(command === undefined ? {} : { source: { kind: 'command', input: { command }, report: { kind: 'reading' } } }),
  } as const);

  const commandMeasurement = (subject: string, value: number) => ({
    exitCode: 0, stdout: '', stderr: '',
    report: { revision: 'checked-out-commit', environment: 'browser', runner: 'fixture-machine',
      reading: { kind: 'value', measure: 'p95', subject, unit: 's', period: { from: 0, to: 1 },
        value, coverage: 'complete' } },
  } as const);

  const orderCases = Array.from({ length: 34 }, (_, index) => `order-${index + 1}`);
  const orderSuite = { ...latencyCondition('checkout', 'check-orders'), caseIds: orderCases };
  const orderReading = (cases: readonly string[], includeLast = true) => {
    const command = commandMeasurement('checkout', 1.8);
    const stdout = JSON.stringify({ ...command.report.reading,
      caseValues: Object.fromEntries((includeLast ? cases : cases.slice(0, -1)).map(id => [id, 1.8])),
    });
    return { ...command, stdout, report: { ...command.report, reading: parseWorkflowReadingReportV1(stdout) } };
  };

  it.each([
    { kind: 'claude', opens: true },
    { kind: 'claude', opens: false },
    { kind: 'claude', opens: true, clearFails: true },
    { kind: 'codex', opens: true },
  ] as const)('closes a reached $kind Goal when the Session opens: $opens', async nativeGoal => {
    const { rows, removals, firing, workflowAction } = await firingGoalFixture();
    const cases = orderCases.slice(0, 33);
    const condition = { ...orderSuite, caseIds: cases };
    const trigger = rows.get(firing.automationId)!.triggers[0]!;
    const event = { v: 1 as const, kind: 'sessionLifecycle' as const, event: 'parentTurnCompleted' as const,
      sourceSessionId: firing.sessionId, sourceTurnId: 'turn', occurredAt: 1 };
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: trigger.kind,
      triggerId: trigger.id, triggerRevision: trigger.revision, occurredAt: event.occurredAt,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id, evidence: event }),
      evidence: { event: event.event, sourceSessionId: event.sourceSessionId,
        sourceTurnId: event.sourceTurnId, policy: { kind: 'everyMatch' } } });
    const h = harness({ nativeGoal, workflowAction, goalConditions: [condition], bypassCommandApprovals: true,
      machineCommandRun: async () => orderReading(cases), checks: [{ verdict: 'done' }], rawAgentOutput: JSON.stringify });
    const run = await h.run(builtin('keep-going'), resolveAutomationWorkflowOccurrenceSeed({
      automationId: firing.automationId, cause, openedEvidence: null,
    }), true, 'first-occurrence');
    expect(run).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.store.list().filter(row => row.blockId === 'check')).toHaveLength(1);
    expect(await h.reopenGoal()).toMatchObject({ workState: { items: [{
      status: 'complete', conditionAnswers: [{ verdict: 'met', coverage: { passed: 33, checked: 33, total: 33 } }],
    }] } });
    const completion = h.store.list().find(row => row.blockId === 'complete-goal');
    expect(completion).toMatchObject({ lifecycle: 'completed' });
    if ('clearFails' in nativeGoal) expect(completion?.result).toMatchObject({ agentGoalFailure: 'native_clear_failed' });
    expect(h.store.list()).toContainEqual(expect.objectContaining({ blockId: 'detach', lifecycle: 'completed' }));
    expect(removals).toEqual([firing.triggerId]);
    expect(rows.get(firing.automationId)?.triggers).toEqual([]);
    expect(h.nativeGoalCalls).toEqual(nativeGoal.kind === 'claude' && nativeGoal.opens ? ['set', 'clear'] : ['set']);
  });

  it.each([
    { value: 1.8, verdict: 'met', status: 'complete' },
    { value: 3, verdict: 'not_met', status: 'active' },
    { value: null, verdict: 'not_known', status: 'active' },
  ] as const)('handles an ordinary Agent turn when the saved condition is $verdict', async ({ value, verdict, status }) => {
    const { firing, workflowAction } = await firingGoalFixture();
    const publish = vi.fn<(batch: SessionGoalCheckBatchV1) => void>();
    const h = harness({ nativeGoal: { kind: 'claude', opens: true }, workflowAction,
      goalConditions: [latencyCondition('checkout', value === null ? undefined : 'check-orders')], bypassCommandApprovals: true,
      machineCommandRun: async () => commandMeasurement('checkout', value ?? 1.8),
      checks: [{ verdict: 'done' }], rawAgentOutput: JSON.stringify, beforeGoalCheckPublish: publish,
      beforeInvocationCommit: fact => {
        if (fact.lifecycle === 'completed' && publish.mock.calls.length === 1) throw new WorkflowRuntimeInterruption();
      } });
    // Leave the actual saved reading for the Agent to use before the Workflow reaches completion.
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).rejects.toThrow('runtime_interrupted');
    const before = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(before).toMatchObject({ status: 'active', revision: expect.any(String), conditionAnswers: [{ verdict }] });
    const result = await h.executeAction('session.goal.set', { sessionId: firing.sessionId, status: 'complete',
      expectedRevision: before?.revision,
    }, { surface: 'agent', authority: 'account_automation', defaultSessionId: firing.sessionId,
      actionCaller: { kind: 'session', sessionId: firing.sessionId, starterDepth: 0, turnDepth: 0 },
    });
    if (verdict === 'met') expect(result).toMatchObject({ ok: true });
    else expect(result).toMatchObject({ ok: false, errorCode: 'goal_conditions_open' });
    expect(await h.reopenGoal()).toMatchObject({ workState: { items: [{ status, revision: before?.revision }] } });
    expect(h.nativeGoalCalls).toEqual(verdict === 'met' ? ['set', 'clear'] : []);
  });

  it("removes an attached Keep going on a person's Finish", async () => {
    const { rows, firing, workflowAction, triggers } = await firingGoalFixture();
    const h = harness({ nativeGoal: { kind: 'claude', opens: true }, workflowAction, goalConditions: [orderSuite],
      bypassCommandApprovals: true, machineCommandRun: async () => orderReading(orderCases, false),
      checks: [{ verdict: 'done' }], rawAgentOutput: JSON.stringify,
      prepareNativeGoalOwner: async () => {
        await triggers.removeSessionKeepGoingTriggers({ sessionId: firing.sessionId },
          { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' } });
      },
    });
    await h.run(builtin('keep-going'), { maxRounds: 1 });
    expect(rows.get(firing.automationId)?.triggers).toHaveLength(1);
    expect(await h.saveGoal({ status: 'complete' })).toMatchObject({ workState: { items: [{ status: 'complete' }] } });
    expect(rows.get(firing.automationId)?.triggers).toEqual([]);
    expect(h.nativeGoalCalls).toEqual(['clear']);
  });

  it('records actual Keep going rounds with incomplete cases and an unavailable Analytics reading', async () => {
    const binding = bindProductAnalyticsReadingV1({
      source: { kind: 'product-analytics', query: { operation: 'trend', input: {
        serverId: 'home', environmentId: 'checkout-production', since: 0,
        until: 86_400_000, bucketMs: 86_400_000, event: 'checkout_started',
      } } },
      presentation: { kind: 'chart', measure: 'uniqueActors' },
    });
    if (!binding?.rangeInput) throw new Error('Expected the Analytics chart to offer a ranged reading');
    const definition = ActionDefinitionV1Schema.parse({
      kindVersion: 1, id: `${binding.action.pluginId}/actions/${binding.action.localId}`,
      title: 'Read selected Analytics', description: null, safety: 'safe',
      placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
      inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    });
    const h = harness({ happierGoal: true, bypassCommandApprovals: true, contributedActions: [definition],
      goalConditions: [orderSuite, {
        id: 'checkout-actors', kind: 'measure', name: 'Checkout actors', proof: 'self', mustStay: false,
        measure: binding.measure, unit: binding.unit, subject: binding.subject,
        comparator: 'gte', target: '10', precision: 0,
        source: { kind: 'reading', binding: { ...binding, rangeInput: binding.rangeInput }, range: { from: 0, to: 86_400_000 } },
      }],
      machineCommandRun: async () => orderReading(orderCases, false),
      invokeContributedAction: async () => ({ ok: false, errorCode: 'plugin_account_execution_artifact_unavailable',
        error: 'plugin_account_execution_artifact_unavailable' }),
      checks: Array.from({ length: 4 }, () => ({ verdict: 'done' })),
      rawAgentOutput: JSON.stringify,
    });
    const run = await h.run(builtin('keep-going'), { maxRounds: 4 });
    const checks = h.store.list().filter(row => row.blockId === 'check' && row.lifecycle === 'completed');
    expect(h.store.list()).toContainEqual(expect.objectContaining({ blockId: 'goal-source-2', lifecycle: 'failed' }));
    expect(await h.readGoal()).toMatchObject({ workState: { items: [{ status: 'active', conditionAnswers: [
      expect.objectContaining({ conditionId: orderSuite.id, verdict: 'not_known', coverage: { passed: 33, checked: 33, total: 34 } }),
      expect.objectContaining({ conditionId: 'checkout-actors', verdict: 'not_known' }),
    ] }] } });
    expect(checks).toHaveLength(4);
    expect(run.finalOutput).toMatchObject({ kind: 'exhausted', rounds: checks.length });
  });

  it.each([33, 34])('settles a fixed Goal from the command report with %i of 34 orders', async passed => {
    const machineCommandRun = vi.fn(async () => orderReading(orderCases, passed === 34));
    const h = harness({ happierGoal: true, bypassCommandApprovals: true, goalConditions: [orderSuite],
      checks: [{ verdict: 'done' }], rawAgentOutput: JSON.stringify, machineCommandRun });
    await h.run(builtin('keep-going'), { maxRounds: 1 });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    const reading = h.store.list().find(row => row.reading !== undefined);
    expect(machineCommandRun).toHaveBeenCalledTimes(1);
    expect(goal).toMatchObject({
      status: passed === 34 ? 'complete' : 'active',
      conditionAnswers: [{
        verdict: passed === 34 ? 'met' : 'not_known',
        coverage: { passed, checked: passed, total: 34 },
        evidence: expect.arrayContaining([{
          kind: 'invocation', invocation: { runId: reading?.runId,
            invocationRecordId: reading?.recordId, invocationAttempt: String(reading?.attempt) },
        }]),
      }],
    });
  });

  it('keeps the original fixed Goal coverage and requires a fresh reading after removing an order', async () => {
    const revised = { ...orderSuite, caseIds: orderCases.slice(0, -1) };
    const reason = 'Order 34 was removed from the acceptance test.';
    const machineCommandRun = vi.fn()
      .mockImplementationOnce(async () => orderReading(orderCases, false))
      .mockImplementationOnce(async () => {
        const previous = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
        await h.saveGoal({ conditions: [revised], expectedRevision: previous?.revision, conditionChangeReason: reason });
        return orderReading(orderCases);
      })
      .mockImplementationOnce(async () => orderReading(revised.caseIds));
    const h = harness({ happierGoal: true, bypassCommandApprovals: true, goalConditions: [orderSuite],
      checks: [{ verdict: 'done' }, { verdict: 'done' }, { verdict: 'done' }],
      rawAgentOutput: JSON.stringify, machineCommandRun });

    await h.run(builtin('keep-going'), { maxRounds: 1 }, true, 'orders-short');
    const original = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(original?.conditionAnswers).toMatchObject([{ coverage: { passed: 33, checked: 33, total: 34 } }]);

    await h.run(builtin('keep-going'), { maxRounds: 1 }, true, 'orders-old-scope');
    const beforeFreshCheck = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(beforeFreshCheck?.revision).not.toBe(original?.revision);
    expect(beforeFreshCheck).toMatchObject({ status: 'active', conditions: [revised],
      conditionHistory: [
        { reason, answer: { condition: { caseIds: orderCases }, coverage: { passed: 33, checked: 33, total: 34 } } },
        { answer: { revision: original?.revision, coverage: { passed: 34, checked: 34, total: 34 } } },
      ],
    });
    expect(beforeFreshCheck?.conditionAnswers ?? []).toEqual([]);

    await h.run(builtin('keep-going'), { maxRounds: 1 }, true, 'orders-new-scope');
    const fresh = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(fresh).toMatchObject({ status: 'complete',
      conditionAnswers: [{ revision: beforeFreshCheck?.revision, condition: { caseIds: revised.caseIds },
        coverage: { passed: 33, checked: 33, total: 33 } }],
    });
    expect(machineCommandRun).toHaveBeenCalledTimes(3);
  });

  it.each([33, 34])('requires the second opinion to address each fixed Goal order (%i of 34)', async passed => {
    const condition = { ...goalConditions[0]!, proof: 'independent' as const, caseIds: orderCases };
    const conditionAnswers = orderCases.map(caseId =>
      ({ conditionId: condition.id, caseId, verdict: 'met', reason: 'The order passed.' }));
    const h = harness({ happierGoal: true, goalConditions: [condition], checks: [{ verdict: 'done', conditionAnswers }],
      opinionConditionAnswers: conditionAnswers.slice(0, passed), rawAgentOutput: JSON.stringify });
    await h.run(builtin('keep-going'), { maxRounds: 1 });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    const opinion = h.store.list().find(row => row.blockId === 'second-opinion' && row.lifecycle === 'completed');
    expect(h.events).toEqual(['check', 'second-opinion']);
    expect(goal).toMatchObject({ status: passed === 34 ? 'complete' : 'active',
      conditionAnswers: [{
        coverage: { passed, checked: passed, total: 34 },
        evidence: expect.arrayContaining([{
          kind: 'invocation', invocation: { runId: opinion?.runId,
            invocationRecordId: opinion?.recordId, invocationAttempt: String(opinion?.attempt) },
        }]),
      }],
    });
  });

  it.each([
    { count: 0, value: 1.8, verdict: 'not_known' },
    { count: 1, value: 3, verdict: 'not_met' },
    { count: 1, value: 1.8, verdict: 'met' },
    { count: 3, value: 1.8, verdict: 'met' },
  ] as const)('uses $count sourced Goal readings once before the verdict ($value s → $verdict)', async ({ count, value, verdict }) => {
    const subjects = Array.from({ length: Math.max(1, count) }, (_, index) => `page-${index + 1}`);
    const calls: string[] = [];
    const h = harness({ happierGoal: true, bypassCommandApprovals: true,
      goalConditions: subjects.map(subject => latencyCondition(subject, count ? subject : undefined)),
      checks: [{ verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result),
      machineCommandRun: async ({ command }) => {
        calls.push(command);
        return commandMeasurement(command, value);
      },
      observeNativeStart: async () => {
        expect(calls).toEqual(count ? subjects : []);
      },
    });
    const run = await h.run(builtin('keep-going'), { maxRounds: 1 });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    const readingRows = h.store.list().filter(row => row.reading !== undefined);
    expect(readingRows).toHaveLength(count);
    expect(h.store.list().filter(row => row.blockId.startsWith('goal-source-'))).toHaveLength(count);
    expect(h.store.list().filter(row => row.blockId === 'goal-sources')).toHaveLength(count ? 1 : 0);
    expect(calls).toHaveLength(count);
    expect(h.launches).toHaveLength(1);
    expect(h.events).toEqual(['check']);
    expect(goal).toMatchObject({ status: verdict === 'met' ? 'complete' : 'active',
      conditionAnswers: subjects.map(conditionId => ({ conditionId, verdict,
        ...(count ? { value: { value, unit: 's', period: { from: 0, to: 1 } } } : {}) })) });
    expect(run.finalOutput).toMatchObject(verdict === 'met'
      ? { kind: 'stop_condition', arm: 0 } : { kind: 'exhausted', rounds: 1 });
  });

  it('saves an unread Command condition and uses its first report on Keep going', async () => {
    const command = vi.fn(async () => {
      const { report, ...output } = commandMeasurement('checkout', 1.8);
      const { revision: _revision, ...withoutRevision } = report;
      return { ...output, report: withoutRevision };
    });
    const { measure: _measure, subject: _subject, ...condition } = latencyCondition('checkout', 'checkout');
    const h = harness({ happierGoal: true, bypassCommandApprovals: true,
      checks: [{ verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result), machineCommandRun: command });
    await expect(h.saveGoal({ objective: 'Finish the objective', conditions: [condition] })).resolves.toMatchObject({
      workState: { items: [expect.objectContaining({ conditions: [condition] })] },
    });
    expect(command).not.toHaveBeenCalled();
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'complete', conditions: [condition], conditionAnswers: [
      { conditionId: 'checkout', verdict: 'met', value: { value: 1.8, unit: 's' } },
    ] });
    expect(command).toHaveBeenCalledTimes(1);
    const source = h.store.list().find(row => row.blockId === 'goal-source-1');
    expect(source?.reading?.source).not.toHaveProperty('revision');
  });

  it('uses the exact settled contribution for a Goal catalog reading', async () => {
    const action = { pluginId: 'com.acme.metrics', localId: 'read' };
    const definition = ActionDefinitionV1Schema.parse({
      kindVersion: 1, id: 'com.acme.metrics/actions/read', title: 'Read latency', description: null, safety: 'safe',
      placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
      inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    });
    const invokeContributedAction = vi.fn<NonNullable<ActionExecutorDeps['invokeContributedAction']>>(
      async () => ({ ok: true, result: commandMeasurement('checkout', 1.8).report.reading }),
    );
    const h = harness({ happierGoal: true, contributedActions: [definition], invokeContributedAction,
      goalConditions: [{ ...latencyCondition('checkout'), source: {
        kind: 'reading', binding: { action, inputs: {}, rangeInput: 'requestedPeriod',
          granularity: 'hour', measure: 'p95', unit: 's', subject: 'checkout' },
        range: { from: 0, to: 1 },
      } }], checks: [{ verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result) });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    expect(invokeContributedAction).toHaveBeenCalledTimes(1);
    expect(invokeContributedAction.mock.calls[0]?.[0]).toMatchObject({
      action, input: { requestedPeriod: { from: 0, to: 1 } }, context: { admittedReadOnlyContributedAction: true },
    });
    const reader = h.store.list().find(row => row.blockId === 'goal-source-1');
    const invocation = { runId: reader?.runId, invocationRecordId: reader?.recordId, invocationAttempt: String(reader?.attempt) };
    expect(reader?.reading).toMatchObject({ source: { kind: 'catalog', invocation, action } });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'complete', conditionAnswers: [
      { conditionId: 'checkout', verdict: 'met', value: { value: 1.8 }, evidence: [{ kind: 'invocation', invocation }] },
    ] });
  });

  it.each([
    { mode: 'latest', secondValue: 12, verdict: 'met', status: 'complete' },
    { mode: 'gap', secondValue: undefined, verdict: 'not_known', status: 'active' },
    { mode: 'fixed', secondValue: 3, verdict: 'not_met', status: 'active' },
  ] as const)('reads the $mode Analytics period through Keep going and reopens its Goal evidence', async ({
    mode, secondValue, verdict, status,
  }) => {
    const week = 7 * 86_400_000;
    const start = Date.UTC(2026, 11, 7);
    const first = { from: start, to: start + week };
    const second = { from: first.to, to: first.to + week };
    let now = first.to + week / 2;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    onTestFinished(() => { clock.mockRestore(); });

    const binding = bindProductAnalyticsReadingV1({
      source: { kind: 'product-analytics', query: { operation: 'trend', input: {
        serverId: 'home', environmentId: 'checkout-production', since: first.from,
        until: first.to, bucketMs: week, event: 'checkout_started',
      } } },
      presentation: { kind: 'chart', measure: 'uniqueActors' },
    });
    if (!binding?.rangeInput) throw new Error('Expected the Analytics chart to offer a ranged reading');
    const range = mode === 'fixed' ? { range: first } : {};
    const condition = {
      id: 'checkout-actors', kind: 'measure', name: 'Checkout actors', proof: 'self', mustStay: false,
      measure: binding.measure, unit: binding.unit, subject: binding.subject,
      comparator: 'gte', target: '10', precision: 0,
      source: { kind: 'reading', binding: { ...binding, rangeInput: binding.rangeInput }, ...range },
    } as const;
    const definition = ActionDefinitionV1Schema.parse({
      kindVersion: 1, id: `${binding.action.pluginId}/actions/${binding.action.localId}`,
      title: 'Read selected Analytics', description: null, safety: 'safe',
      placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
      inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    });
    const queried = vi.fn(async (_action: string, input: unknown) => {
      const { since, until } = (input as { input: { since: number; until: number } }).input;
      return { result: { totalEvents: 100, uniqueActors: 100, buckets: [
        { at: first.from, events: 3, uniqueActors: 3 },
        ...(mode === 'gap' ? [] : [{ at: second.from, events: 12, uniqueActors: 12 }]),
        { at: second.to, events: 99, uniqueActors: 99 },
      ].filter(bucket => bucket.at >= since && bucket.at < until) } };
    });
    const publish = vi.fn<(batch: SessionGoalCheckBatchV1) => void>();
    const h = harness({
      happierGoal: true, contributedActions: [definition],
      invokeContributedAction: async ({ input, signal }) => {
        const result = await readProductAnalyticsSelection(ProductAnalyticsReadingInputV1Schema.parse(input), {
          invokedAtMs: Date.now(), signal: signal ?? new AbortController().signal,
          // The stub serves only the hosted Analytics Action from this reader.
          services: { actions: { execute: queried as ActionsService['execute'] } },
        });
        // The stored evidence must still use the period requested before the boundary.
        if (queried.mock.calls.length === 1) now += week;
        return { ok: true, result };
      },
      checks: [{ verdict: 'done' }, { verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result),
      beforeGoalCheckPublish: publish,
    });
    const saved = SessionGoalGetResponseV1Schema.parse(await h.saveGoal({
      objective: 'Reach weekly checkout activity', conditions: [condition],
    })).workState?.items[0];
    expect(saved).toMatchObject({ status: 'active' });

    await expect(h.run(builtin('keep-going'), { maxRounds: 2 })).resolves.toMatchObject({ state: 'succeeded' });
    const finalPeriod = mode === 'fixed' ? first : second;
    expect(queried.mock.calls.map(([, input]) => input)).toMatchObject([first, finalPeriod].map(period => ({
      operation: 'trend', input: { since: period.from, until: period.to, event: 'checkout_started' },
    })));
    expect(publish.mock.calls.map(([batch]) => batch.answers)).toMatchObject([
      [{ verdict: 'not_met', value: { value: 3, unit: 'count', period: first } }],
      [{ verdict, ...(secondValue === undefined
        ? { evidenceReason: 'reading_partial' }
        : { value: { value: secondValue, unit: 'count', period: finalPeriod } }) }],
    ]);
    const reopened = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(reopened).toMatchObject({
      revision: saved?.revision, status, conditions: [condition], conditionAnswers: publish.mock.calls[1]?.[0].answers,
    });
    if (secondValue === undefined) expect(reopened?.conditionAnswers?.[0]).not.toHaveProperty('value');
  });

  it('runs each admitted Goal source once again in the next check round', async () => {
    const command = vi.fn(async () => commandMeasurement('checkout', 3));
    const h = harness({ happierGoal: true, bypassCommandApprovals: true,
      goalConditions: [latencyCondition('checkout', 'checkout')], checks: [{ verdict: 'done' }, { verdict: 'done' }],
      rawAgentOutput: result => JSON.stringify(result), machineCommandRun: command });
    const run = await h.run(builtin('keep-going'), { maxRounds: 2 });
    expect(run.finalOutput).toMatchObject({ kind: 'exhausted', rounds: 2 });
    expect(command).toHaveBeenCalledTimes(2);
    expect(h.launches).toHaveLength(2);
    const rows = h.store.list().filter(row => row.reading !== undefined);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map(row => JSON.stringify(row.path.scope))).size).toBe(2);
  });

  it('preserves the Command approval refusal on its Goal condition without dispatching', async () => {
    const command = vi.fn(async () => commandMeasurement('checkout', 1.8));
    const h = harness({ happierGoal: true,
      goalConditions: [latencyCondition('checkout', 'checkout')], checks: [{ verdict: 'done' }],
      rawAgentOutput: result => JSON.stringify(result), machineCommandRun: command });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    expect(command).not.toHaveBeenCalled();
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    const invocation = h.store.list().find(row => row.blockId === 'goal-source-1');
    expect(invocation).toMatchObject({ lifecycle: 'failed', reason: 'approvals_not_supported' });
    expect(goal).toMatchObject({ status: 'active', conditionAnswers: [
      { conditionId: 'checkout', verdict: 'not_known', evidenceReason: 'source_failed', sourceFailure: {
        code: 'approvals_not_supported', invocation: { invocationRecordId: invocation?.recordId },
      } },
    ] });
  });

  it('keeps a failed Goal reading typed and counts a sibling reading', async () => {
    const h = harness({ happierGoal: true, bypassCommandApprovals: true,
      goalConditions: [latencyCondition('checkout', 'checkout'), latencyCondition('catalog', 'catalog')],
      checks: [{ verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result),
      machineCommandRun: async ({ command }) => command === 'checkout'
        ? { exitCode: 1, stdout: '', stderr: 'Unavailable',
          report: { revision: 'checked-out-commit', environment: 'browser', runner: 'fixture-machine',
            reading: { kind: 'unavailable', reason: 'command_failed' } } }
        : commandMeasurement(command, 1.8),
    });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    const failed = h.store.list().find(row => row.blockId === 'goal-source-1');
    expect(failed).toMatchObject({ lifecycle: 'failed', reason: 'command_failed',
      reading: { reading: { kind: 'unavailable', reason: 'command_failed' } } });
    expect(goal).toMatchObject({ status: 'active', conditionAnswers: [
      { conditionId: 'checkout', verdict: 'not_known', evidenceReason: 'source_failed', sourceFailure: {
        code: 'command_failed',
        invocation: { runId: failed?.runId, invocationRecordId: failed?.recordId, invocationAttempt: String(failed?.attempt) },
      } },
      { conditionId: 'catalog', verdict: 'met' },
    ] });
    expect(h.store.list().filter(row => row.reading)).toHaveLength(2);
  });

  it('keeps a Goal reading issued before an edit in history', async () => {
    const original = latencyCondition('checkout', 'checkout');
    const changed = { ...original, target: '1' };
    const h = harness({ happierGoal: true, bypassCommandApprovals: true,
      goalConditions: [original], checks: [{ verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result),
      machineCommandRun: async () => {
        await expect(h.saveGoal({ conditions: [changed] })).resolves.toMatchObject({
          workState: { items: [expect.objectContaining({ conditions: [changed] })] },
        });
        return commandMeasurement('checkout', 1.8);
      },
    });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'active', conditions: [changed],
      conditionHistory: [{ answer: { conditionId: 'checkout', verdict: 'met' } }] });
    expect(goal?.conditionAnswers ?? []).toEqual([]);
  });

  it('keeps person and unaddressed measure conditions open despite the checker claiming success', async () => {
    const conditions = [
      { ...goalConditions[0]!, proof: 'person' as const },
      { id: 'latency', name: 'Checkout latency', kind: 'measure', measure: 'p95', subject: 'checkout',
        comparator: 'lte', target: '200', unit: 'ms', precision: 0, proof: 'self', mustStay: false },
    ] satisfies NonNullable<SessionGoalSetRequestV1['conditions']>;
    const conditionAnswers = conditions.map(condition => ({
      conditionId: condition.id, verdict: 'met', reason: 'Everything passed.',
    }));
    const h = harness({ happierGoal: true, goalConditions: conditions, checks: [{ verdict: 'done', conditionAnswers }],
      rawAgentOutput: value => JSON.stringify(value) });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 1 },
    });
    expect(h.events).toEqual(['check']);
    expect(h.goals).toHaveLength(0);
    expect(h.goalReceiptWrites).toBe(1);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'active', conditionAnswers: [
      { conditionId: 'checkout-tests', verdict: 'not_known', evidenceReason: 'proof_missing' },
      { conditionId: 'latency', verdict: 'not_known', evidenceReason: 'selection_missing' },
    ] });
  });

  it.each(['agree', 'disagree'] as const)('settles an independent Goal condition when the separate checker says %s', async opinion => {
    const condition = { ...goalConditions[0]!, proof: 'independent' as const };
    const h = harness({ happierGoal: true, goalConditions: [condition], opinion, checks: [{
      verdict: 'done', conditionAnswers: [{ conditionId: condition.id, verdict: 'met', reason: 'The tests passed.' }],
    }], rawAgentOutput: value => JSON.stringify(value) });
    const saved = SessionGoalGetResponseV1Schema.parse(await h.saveGoal({
      objective: 'Finish the objective', conditions: [condition],
    })).workState;
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: opinion === 'agree'
        ? { kind: 'stop_condition', arm: 0 } : { kind: 'exhausted', rounds: 1 },
    });
    const check = h.store.list().find(row => row.blockId === 'check' && row.lifecycle === 'completed');
    const second = h.store.list().find(row => row.blockId === 'second-opinion' && row.lifecycle === 'completed');
    expect(second?.recordId).toBeDefined();
    expect(h.events).toEqual(['check', 'second-opinion']);
    expect(h.goalReceiptWrites).toBe(1);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: opinion === 'agree' ? 'complete' : 'active',
      conditionAnswers: [{ conditionId: condition.id, verdict: opinion === 'agree' ? 'met' : 'not_met',
        invocation: { invocationRecordId: check?.recordId },
        evidence: [{ kind: 'invocation', invocation: { invocationRecordId: second?.recordId } }],
      }],
    });
    expectNativeGoalStanding(saved, goal);
  });

  it('keeps an independent opinion in history when only its firing trigger changed', async () => {
    const { rows, removals, firing, workflowAction } = await firingGoalFixture();
    const condition = { ...goalConditions[0]!, proof: 'independent' as const };
    const firstOccurrence = { automationId: firing.automationId, triggerId: firing.triggerId, expectedRevision: 0 };
    const h = harness({
      happierGoal: true, goalConditions: [condition], workflowAction, opinion: 'agree',
      goalCheckTrigger: { firing: { ...firstOccurrence, sessionId: firing.sessionId }, read: async id => rows.get(id) ?? null },
      checks: [{ verdict: 'done', conditionAnswers: [{ conditionId: condition.id, verdict: 'met', reason: 'The tests passed.' }] }, { verdict: 'no_progress' }],
      rawAgentOutput: value => JSON.stringify(value),
      observeNativeStart: async (_sessionId, request) => {
        if (typeof request.instructions !== 'string' || !request.instructions.includes('Before this goal')) return;
        const row = rows.get(firing.automationId)!;
        rows.set(row.id, { ...row, templateVersion: row.templateVersion + 1,
          triggers: row.triggers.map(trigger => ({ ...trigger, revision: trigger.revision + 1 })) });
      },
    });
    await expect(h.run(builtin('keep-going'), {
      automationId: firing.automationId, triggerId: firing.triggerId, firingTrigger: firstOccurrence, maxRounds: 2,
    }, true, 'first-occurrence'))
      .resolves.toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 3 } });
    expect(h.store.list().some(row => ['notify', 'complete-goal', 'detach'].includes(row.blockId)
      && row.lifecycle === 'completed')).toBe(false);
    const second = h.store.list().find(row => row.blockId === 'second-opinion' && row.lifecycle === 'completed');
    expect(second?.recordId).toBeDefined();
    expect(rows.get(firing.automationId)?.triggers.map(trigger => trigger.revision)).toEqual([1]);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ title: 'Finish the objective', status: 'active', conditionHistory: [{ answer: {
      conditionId: condition.id, verdict: 'met', evidence: [{ kind: 'invocation', invocation: { invocationRecordId: second?.recordId } }],
    } }] });
    expect(goal?.conditionAnswers ?? []).toEqual([]);
    expect(removals).toEqual([]);
    expect(h.events).toEqual(['check', 'second-opinion']);
  });

  it('keeps a revised Goal open when the old check reports its conditions met', async () => {
    const revised = [{ ...goalConditions[0]!, words: 'The checkout tests pass on two computers.' }, goalConditions[1]!];
    const conditionAnswers = goalConditions.map(condition => ({
      conditionId: condition.id, verdict: 'met', reason: 'The original requirement was verified.',
    }));
    const h = harness({
      happierGoal: true, goalConditions, checks: [{ verdict: 'done', conditionAnswers }],
      rawAgentOutput: value => JSON.stringify(value),
      observeNativeStart: async () => {
        await expect(h.saveGoal({ objective: 'Finish the revised objective', conditions: revised })).resolves.toMatchObject({
          workState: { items: [expect.objectContaining({ title: 'Finish the revised objective', conditions: revised })] },
        });
      },
    });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    const check = h.store.list().find(row => row.blockId === 'check' && row.lifecycle === 'completed');
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({
      title: 'Finish the revised objective', status: 'active', conditions: revised,
      conditionHistory: conditionAnswers.map(answer => ({ answer: {
        ...answer, invocation: {
          runId: check?.runId, invocationRecordId: check?.recordId, invocationAttempt: String(check?.attempt),
        },
      } })),
    });
    expect(goal?.conditionAnswers ?? []).toEqual([]);
    expect(h.events).toEqual(['check']);
  });

  it('refuses guarded completion of a Goal with open conditions and allows manual completion', async () => {
    const h = harness({ happierGoal: true, goalConditions, checks: [{ verdict: 'progress' }] });
    await h.run(builtin('keep-going'), { maxRounds: 1 });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    if (!goal?.revision) throw new Error('Goal revision unavailable');
    // Exercise the refusal beneath the condition-based stop decision. An open
    // Goal never needs to take that branch once the checker uses the evaluator.
    await expect(h.run({ version: 1, defaults: {}, inputs: [], blocks: [{
      kind: 'action', id: 'complete-goal', actionId: SESSION_GOAL_ACTION_IDS_V1.set, onFailure: { then: 'continue' },
      input: { sessionId: { kind: 'origin_session_id' }, status: { kind: 'literal', value: 'complete' },
        expectedRevision: { kind: 'literal', value: goal.revision } },
    }] })).resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true });
    const completion = h.store.list().find(row => row.blockId === 'complete-goal');
    if (!completion) throw new Error('Completion invocation unavailable');
    await expect(h.executeAction('workflow.run.invocations.get', { runId: completion.runId, invocationId: completion.recordId },
      { surface: 'ui' })).resolves.toMatchObject({ ok: true, result: { invocation: {
      index: { lifecycle: 'failed' }, progress: { reason: { code: 'goal_conditions_open' } },
    } } });
    await expect(h.readGoal()).resolves.toMatchObject({ workState: { items: [expect.objectContaining({ status: 'active' })] } });
    await expect(h.saveGoal({ status: 'complete' })).resolves.toMatchObject({
      workState: { items: [expect.objectContaining({ status: 'complete' })] },
    });
  });
  it('lets the independent Keep Going checker verify the recent turn before completing the goal', async () => {
    const evidence = 'The session replied LOOKS3-READY as requested.';
    const checkerPrompts: string[] = [];
    const h = harness({
      checks: [{ verdict: 'done' }],
      recentSessionTurn: evidence,
      observeNativeStart: async (_sessionId, request) => {
        if (typeof request.instructions === 'string' && request.instructions.includes('Before this goal')) {
          checkerPrompts.push(request.instructions);
        }
      },
    });
    const run = await h.run(builtin('keep-going'), { secondOpinion: true });
    expect(checkerPrompts).toEqual([expect.stringContaining(evidence)]);
    expect(run).toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 },
    });
    expect(h.events).toContain('second-opinion');
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }]);
  });
  it.each([undefined, 50])('handles an HTTP 500 from usage accounting with token budget %s', async (tokenBudget) => {
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, updatedAt: 1 } };
      }
      if (new URL(url).pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId: 'origin', updatedAt: 4, turns: [] } };
      if (!url.endsWith('/v2/sessions/origin')) throw new Error(`Unexpected Session read: ${url}`);
      return { status: 200, data: { session: createSessionRecordFixture({ id: 'origin', encryptionMode: 'plain',
        metadata: JSON.stringify({ machineId: workspace.machineId, path: workspace.directory, sessionWorkStateV1: {
          v: 1, backendId: 'test', updatedAt: 10, primaryItemId: 'goal',
          items: [{ id: 'goal', kind: 'goal', origin: 'happier', title: 'Ship', status: 'active', updatedAt: 10,
            startedAt: 5, ...(tokenBudget === undefined ? {} : { tokenBudget }) }],
        } }) }) } };
    });
    const usage = vi.spyOn(axios, 'post').mockResolvedValue({ status: 500, data: {} });
    onTestFinished(() => { get.mockRestore(); usage.mockRestore(); });
    const h = harness({ checks: [{ verdict: 'progress' }, { verdict: 'done' }],
      sessionContext: createProductionWorkflowSessionContextReader({ credentials, machineId: workspace.machineId, originSessionId: 'origin' }) });
    const run = h.run(builtin('keep-going'), { secondOpinion: true });
    if (tokenBudget !== undefined) {
      await expect(run).rejects.toThrow('workflow_session_context_unavailable');
      expect(h.events).toEqual(['check']);
      expect(usage).toHaveBeenCalledTimes(2);
      expect(h.goals).toEqual([]);
      return;
    }
    await expect(run).resolves.toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.events).toEqual(['check', 'continue', 'check', 'second-opinion']);
    const completedSteps = h.store.list().filter(row => h.events.includes(row.blockId) && row.lifecycle === 'completed');
    expect(completedSteps).toHaveLength(4);
    for (const step of completedSteps) {
      expect(step.input?.input).toContainEqual(expect.objectContaining({ usage: { kind: 'unavailable' } }));
    }
    expect(usage).toHaveBeenCalledTimes(completedSteps.length);
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }]);
    expect(h.goalReceiptWrites).toBe(0);
  });
  it.each(['disagree', 'uncertain'] as const)('notifies without completing or parking on second-opinion %s', async (opinion) => {
    const h = harness({ checks: [{ verdict: 'done' }], opinion });
    expect(await h.run(builtin('keep-going'), { secondOpinion: true })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.goals).toEqual([]); expect(h.notifications).toHaveLength(1);
    expect(h.store.list().some((row) => row.lifecycle === 'waiting_for_review')).toBe(false);
  });
  it.each([
    { checks: [{ verdict: 'progress' }], usage: 10, budget: 10, arm: 1 },
    { checks: [{ verdict: 'no_progress' }, { verdict: 'no_progress' }], arm: 2 },
  ])('stops without goal writes on budget or trailing strikes $arm', async ({ arm, ...fixtures }) => {
    const h = harness(fixtures);
    expect(await h.run(builtin('keep-going'), { strikes: 2 })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm } });
    expect(h.goals).toEqual([]);
  });
  it('resets trailing strikes on progress and honors a non-default round cap', async () => {
    const h = harness({ checks: [{ verdict: 'no_progress' }, { verdict: 'progress' }, { verdict: 'no_progress' }] });
    expect(await h.run(builtin('keep-going'), { strikes: 2, maxRounds: 3 })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 3 } });
    expect(h.goals).toEqual([]);
  });
  it('runs default Review without missing Judge results and verifies before the second panel', async () => {
    let comments = [ReviewCommentV1Schema.parse({ v: 1, id: 'finding-1', accountId: 'account', projectId: 'project',
      sessionId: 'origin', anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      body: 'A material finding', bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: 'builtin-run' },
      state: 'open', flags: {}, dispositions: {}, threadId: 'finding-1', transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 })];
    const h = harness({ comments: () => comments, checks: [{ verdict: 'continue' }, { verdict: 'converged' }], session: (id, input) => {
      expect(id).toBe('verify');
      expect(input.values).toHaveLength(1); expect(JSON.stringify(input.values)).toContain('finding-1');
      comments = []; return 'verified and fixed';
    } });
    expect(await h.run(historicalReview(), { reviewers: engineReviewers([engine, otherEngine]) })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.events).not.toContain('judge');
    expect(h.events.indexOf('verify')).toBeGreaterThan(h.events.indexOf('check'));
    expect(h.events.slice(h.events.indexOf('verify') + 1).filter((event) => event === 'review')).toHaveLength(2);
    expect(h.launches.filter(({ request }) => request.intent === 'review').every(({ request, sessionId }) =>
      sessionId === null && request.instructions === 'Review the changes made in this session.')).toBe(true);
    expect(String(h.launches.find(({ request }) => request.intent === 'agent')?.request.instructions)).toContain('A material finding');
  });
  it.each([{ engines: ['codex'] }, { engines: [engine, otherEngine] }])('supplies the complete requested engine set to Check for a zero-finding panel: $engines', async ({ engines }) => {
    const h = harness();
    const reviewers = engineReviewers(engines);
    await h.run(historicalReview(), { reviewers, maxRounds: 1 });
    const check = h.store.list().find(row => row.blockId === 'check');
    // READY227 supplied completed/materialized outcomes and no commentIds,
    // but omitted the requested engines, so Check could not establish coverage.
    expect(check?.input?.input).toContainEqual(reviewers);
    expect(check?.input?.input).toContainEqual(expect.arrayContaining(engines.map(() => expect.objectContaining({
      status: 'completed', results: { review: expect.objectContaining({ commentIds: [],
        perEngineOutcome: [expect.objectContaining({ key: reviewReviewerIdForSelectionV1(0), outcome: 'completed', materialization: { kind: 'complete' } })],
      }) },
    }))));
  });
  it('reports once without fixing or another panel, with Judge off', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }], session: (id, input) => {
      expect(id).toBe('report');
      expect(input.values).toHaveLength(1); return 'verified only';
    } });
    expect(await h.run(historicalReview(), { reviewers: engineReviewers([engine, otherEngine]), apply: 'report' })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 1 } });
    expect(h.events.filter((event) => event === 'review')).toHaveLength(2); expect(h.events).not.toContain('verify');
  });
  it('notifies after non-convergence without parking or leaving the next run blocked', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }] });
    expect(await h.run(historicalReview(), { reviewers: engineReviewers([engine, otherEngine]), maxRounds: 1 })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 1 } });
    expect(h.notifications).toHaveLength(1); expect(h.store.list().some((row) => row.lifecycle === 'waiting_for_review')).toBe(false);
  });
  it('retains a failed reviewer as check evidence rather than losing the round', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }], reviewerFailureCode: 'native_review_failed' });
    expect(await h.run(historicalReview(), { reviewers: engineReviewers([engine, otherEngine]), maxRounds: 1 }))
      .toMatchObject({ state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 1 } });
    expect(String(h.launches.find(({ request }) => request.intent === 'agent')?.request.instructions)).toContain('native_review_failed');
    expect(h.notifications).toHaveLength(1);
  });
  it('collects a reviewer that provably launched no run while preserving its successful sibling', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }], reviewLaunchFailureAgentId: agentTarget.identity.localId });
    expect(await h.run(historicalReview(), { reviewers: engineReviewers([engine, otherEngine]), maxRounds: 1 }))
      .toMatchObject({ state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 1 } });
    expect(h.store.list().map(({ blockKind, lifecycle, reason }) => ({ blockKind, lifecycle, reason })))
      .toContainEqual({ blockKind: 'action', lifecycle: 'failed', reason: 'execution_run_target_unavailable' });
    const reviewLaunches = h.launches.filter(({ request }) => request.intent === 'review');
    expect(reviewLaunches).toHaveLength(1);
    expect(areSameAgentRoutingIdentity(
      readBackendTargetRefV2(reviewLaunches[0].request.backendTarget).backendId,
      otherAgentTarget.identity.localId,
    )).toBe(true);
    expect(h.notifications).toHaveLength(1);
  });
  it.each([
    { verdict: 'dismiss', project: true }, { verdict: 'dismiss', project: false },
    { verdict: 'uphold', project: true }, { verdict: 'uphold', project: false },
  ] as const)('applies $verdict through the canonical scoped CAS Action (project: $project)', async ({ verdict, project }) => {
    const scope: Record<string, JsonValue> = project ? { projectId: 'project' } : { workspace: { machineId: 'machine', path: '/repo' } };
    let comment = ReviewCommentV1Schema.parse({ v: 1, id: 'finding-1', accountId: 'account', ...scope,
      sessionId: 'origin', anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      body: 'A disputed finding', bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: 'builtin-run' },
      state: 'open', flags: { disputed: true }, dispositions: {}, threadId: 'finding-1', transitions: [],
      createdAt: 1, updatedAt: 1, serverRevision: 2 });
    const writes: unknown[] = [];
    const h = harness({ actionsSettings: allowedCommentActions, comments: () => [comment], judgeVerdicts: [{ commentId: comment.id, verdict,
      reason: 'Concrete evidence', expectedServerRevision: comment.serverRevision, expectedState: comment.state,
      clientMutationId: 'judge-finding-1-r2', ...scope,
      ...(verdict === 'dismiss' && project ? { evidence: [{ kind: 'reasoning', message: 'Proof' }] } : {}) }],
      checks: [{ verdict: verdict === 'dismiss' ? 'converged' : 'continue' }],
      commentWrite: async (actionId, input) => {
        writes.push(input);
        expect(actionId).toBe(verdict === 'dismiss' ? 'reviews.comments.transition' : 'reviews.comments.setDisposition');
        comment = { ...comment, serverRevision: 3, ...(verdict === 'dismiss' ? { state: 'dismissed' as const }
          : { dispositions: { 'workflow:builtin-run': 'blocking' as const } }) };
        return { comment };
      },
    });
    const retained = await accepted(historicalReview(), { reviewers: engineReviewers([engine]), useJudge: true, maxRounds: 1 });
    expect(await h.runAccepted(retained)).toMatchObject({ state: 'succeeded' });
    expect(writes).toEqual([expect.objectContaining({ ...scope, commentId: 'finding-1', expectedServerRevision: 2,
      clientMutationId: 'judge-finding-1-r2', ...(verdict === 'dismiss' ? { expectedState: 'open', toState: 'dismissed', reason: 'Concrete evidence',
        ...(project ? { evidence: [{ kind: 'reasoning', message: 'Proof' }] } : {}) }
        : { disposition: 'blocking' }) })]);
    const check = h.launches.find(({ request }) => typeof request.instructions === 'string' && request.instructions.includes('Check convergence'));
    expect(String(check?.request.instructions)).toContain(verdict === 'dismiss' ? 'dismissed' : 'blocking');
  });
  it('keeps a rejected CAS verdict unresolved and reaches the persisted convergence check', async () => {
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'finding-1', accountId: 'account', projectId: 'project',
      sessionId: 'origin', anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      body: 'Unresolved after concurrent edit', bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: 'builtin-run' },
      state: 'open', flags: { disputed: true }, dispositions: {}, threadId: 'finding-1', transitions: [],
      createdAt: 1, updatedAt: 1, serverRevision: 3 });
    const h = harness({ actionsSettings: allowedCommentActions, judgeVerdicts: [{ commentId: 'finding-1', verdict: 'dismiss', reason: 'Evidence',
      expectedServerRevision: 2, expectedState: 'open', clientMutationId: 'judge-r2', projectId: 'project' }],
      comments: () => [comment], checks: [{ verdict: 'continue' }],
      commentWrite: async () => ({ ok: false, errorCode: 'review_comment_conflict', error: 'review_comment_conflict' }),
    });
    await expect(h.run(historicalReview(), { reviewers: engineReviewers([engine]), useJudge: true, maxRounds: 1 }))
      .resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true, finalOutput: { kind: 'exhausted', rounds: 1 } });
    expect(h.events).toContain('check');
    const check = h.launches.find(({ request }) => typeof request.instructions === 'string' && request.instructions.includes('Check convergence'));
    expect(String(check?.request.instructions)).toContain('Unresolved after concurrent edit');
    expect(comment.state).toBe('open');
    expect(h.store.list().find((row) => row.blockId === 'dismiss-project'))
      .toMatchObject({ lifecycle: 'failed', reason: 'review_comment_conflict' });
    expect(h.notifications).toHaveLength(1);
  });
  it.each([false, true])('reads only current panel findings amid retained session history (Judge: %s)', async (useJudge) => {
    const comments = Array.from({ length: 54 }, (_, index) => ReviewCommentV1Schema.parse({ v: 1,
      id: `finding-${index}`, accountId: 'account', projectId: 'project', sessionId: 'origin',
      anchor: { kind: 'line', filePath: 'a.ts', line: index + 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      body: `Persisted finding body [${index}]`, bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: index < 51 ? 'other-run' : 'builtin-run' },
      state: 'resolved', flags: {}, dispositions: {}, threadId: `finding-${index}`, transitions: [],
      createdAt: 1, updatedAt: 1, serverRevision: 1 }));
    const current = comments.slice(-3);
    const unrelated = comments.slice(0, -3);
    const h = harness({ comments: () => comments, panelCommentIds: current.map((comment) => comment.id) });
    await expect(h.run(historicalReview(), { reviewers: engineReviewers([engine]), maxRounds: 1, useJudge }))
      .resolves.toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    const check = h.launches.find(({ request }) => typeof request.instructions === 'string' && request.instructions.includes('Check convergence'));
    for (const comment of current) expect(String(check?.request.instructions)).toContain(comment.body);
    for (const comment of unrelated) expect(String(check?.request.instructions)).not.toContain(comment.body);
    expect(h.commentReads).toHaveLength(current.length * (useJudge ? 2 : 1));
    expect(h.commentReads.every((read) => read.actionId === 'reviews.comments.get' && current.some((comment) => comment.id === read.commentId))).toBe(true);
    const judge = h.launches.find(({ request }) => typeof request.instructions === 'string' && request.instructions.includes('Rule only on disputed'));
    if (useJudge) {
      for (const comment of current) expect(String(judge?.request.instructions)).toContain(comment.body);
      for (const comment of unrelated) expect(String(judge?.request.instructions)).not.toContain(comment.body);
    } else expect(judge).toBeUndefined();
  });
  it('keeps a missing panel comment as persisted convergence failure evidence', async () => {
    const h = harness({ panelCommentIds: ['missing-finding'], checks: [{ verdict: 'continue' }] });
    await expect(h.run(historicalReview(), { reviewers: engineReviewers([engine]), maxRounds: 1 }))
      .resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true, finalOutput: { kind: 'exhausted', rounds: 1 } });
    const check = h.launches.find(({ request }) => typeof request.instructions === 'string' && request.instructions.includes('Check convergence'));
    expect(String(check?.request.instructions)).toContain('review_comment_not_found');
    expect(h.notifications).toHaveLength(1);
  });
  it('refuses an undeclared apply mode before launching any reviewer or verification turn', async () => {
    const h = harness();
    await expect(h.run(historicalReview(), { reviewers: engineReviewers([engine]), apply: 'anything' })).rejects.toThrow('invalid_input');
    expect(h.launches).toEqual([]);
    expect(h.events).toEqual([]);
  });
  it.each(['uphold', 'dismiss'] as const)('keeps the person\'s own Ask first for Judge %s before the native mutation', async verdict => {
    // Starting the Run answers the default question (84270874eb2); an Ask the person set stays.
    const h = harness({ actionsSettings: askCommentActions, judgeVerdicts: [{ commentId: 'finding-1', verdict, reason: 'Evidence',
      expectedServerRevision: 2, expectedState: 'open', clientMutationId: 'judge-r2', projectId: 'project' }],
      checks: [{ verdict: 'continue' }],
      commentWrite: async () => { throw new Error('Unapproved comment mutation'); },
    });
    await expect(h.run(historicalReview(), { reviewers: engineReviewers([engine]), useJudge: true, maxRounds: 1 }))
      .resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true, finalOutput: { kind: 'exhausted', rounds: 1 } });
    expect(h.events).not.toContain(verdict === 'uphold' ? 'reviews.comments.setDisposition' : 'reviews.comments.transition');
    expect(h.events).toContain('check');
    expect(h.store.list().find((row) => row.blockId === `${verdict}-project`))
      .toMatchObject({ lifecycle: 'failed', reason: 'approvals_not_supported' });
  });
  it.each([false, true])('plans with two detached engines and pauses synthesis (origin: %s)', async (origin) => {
    const h = harness();
    const result = await h.run(builtin('plan-with-a-panel'), { request: 'Plan it', engines: [engine, otherEngine] }, origin);
    expect(result, JSON.stringify({ result, events: h.events, rows: h.store.list().filter((row) => row.lifecycle === 'failed') })).toMatchObject({ state: 'waiting_for_review' });
    expect(h.launches.every(({ sessionId }) => sessionId === null)).toBe(true);
    const planners = h.launches.filter(({ request }) => String(request.instructions).includes('Draft a read-only plan'));
    expect(planners).toHaveLength(2);
    expect(planners.map(({ request }) => request)).toEqual(expect.arrayContaining([agentTarget, otherAgentTarget].map(target => expect.objectContaining({
      intent: 'agent', permissionMode: 'read_only', instructions: expect.stringContaining('Plan it'),
      backendTarget: target,
    }))));
    expect(planners.every(({ request }) => String(request.instructions).includes('Do not implement changes'))).toBe(true);
    expect(h.store.list().filter((row) => row.blockId === 'plan')).toHaveLength(2);
    for (const row of h.store.list().filter((row) => row.blockId === 'plan')) {
      expect(row).toMatchObject({ lifecycle: 'completed', result: 'native result', resultContract: { kind: 'text' } });
    }
    expect(h.launches.find(({ request }) => String(request.instructions).includes('Return a document explaining'))?.request.instructions)
      .toContain('native result');
    expect(h.store.list().find((row) => row.blockId === 'synthesis')).toMatchObject({ lifecycle: 'waiting_for_review',
      result: { document: 'A plan' }, resultContract: { kind: 'json' } });
  });
  it('plans with request alone and no manufactured Session or planner leaves', async () => {
    const h = harness();
    expect(await h.run(builtin('plan-with-a-panel'), { request: 'Plan it' }, false)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.events).toEqual(['synthesis']); expect(h.launches[0]?.sessionId).toBeNull();
  });
  it('keeps the previous round context in the held Panel plan through ordinary input materialization', async () => {
    const h = harness();
    const previousRoundContext = { outcomes: [{ status: 'completed', answer: 'prior-plan-sentinel' },
      { status: 'failed', reason: 'previous planner unavailable' }] };
    expect(await h.run(builtin('plan-with-a-panel'), { request: 'Refine it', engines: [engine], previousRoundContext }, false))
      .toMatchObject({ state: 'waiting_for_review' });
    const plannerInstructions = h.launches.find(({ request }) => String(request.instructions).includes('Draft a read-only plan'))?.request.instructions;
    expect(plannerInstructions).toContain('Refine it');
    expect(plannerInstructions).toContain('prior-plan-sentinel');
    expect(plannerInstructions).toContain('previous planner unavailable');
    expect(h.launches.find(({ request }) => String(request.instructions).includes('Return a document explaining'))?.request.instructions)
      .toContain('prior-plan-sentinel');
    expect(h.launches.find(({ request }) => String(request.instructions).includes('Return a document explaining'))?.request.instructions)
      .toContain('previous planner unavailable');
    expect(h.store.list().find((row) => row.blockId === 'synthesis'))
      .toMatchObject({ lifecycle: 'waiting_for_review', result: { document: 'A plan' } });
  });
  it.each(['disagree', 'uncertain'] as const)('holds the PR effect on %s', async (opinion) => {
    const h = harness({ opinion });
    expect(await h.run(builtin('open-a-pull-request'), { base: 'main', title: 'PR' }, false)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.events).toEqual(['second-opinion']);
  });
  it.each(['allow', 'ask'] as const)('counts questions after a PR disagreement with an explicit %s profile', async (policy) => {
    const actionId = 'scm.pullRequest.openOrReuse';
    const profile = ApprovalProfileV1Schema.parse({ id: 'pr-policy', name: 'PR policy',
      ...(policy === 'allow' ? { approvalWaivedSurfaces: { [actionId]: ['agent'] } }
        : { actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }),
    });
    const questions: string[] = [];
    let approval: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | undefined;
    const h = harness({ opinion: 'disagree',
      readApprovalProfile: id => bindApprovalProfileV1([{ id: profile.id, profile }], id),
      approvalsCreate: async ({ request }) => {
        approval = request;
        questions.push(request.actionId);
        return { artifactId: 'pr-approval' };
      },
      approvalsGet: async ({ artifactId }) => artifactId === 'pr-approval' ? approval ?? null : null,
    });
    const definition = builtin('open-a-pull-request');
    const runId = 'builtin-run';
    const snapshot = await accepted({ ...definition, defaults: { ...definition.defaults, approvalProfileId: profile.id } },
      { base: 'main', title: 'PR' }, false);
    const started = await h.runAccepted({ ...snapshot, origin: { kind: 'direct', ...snapshot.origin,
      authenticatedStarterV1: { requestRef: 'pr-start', requester: { serverId: 'home', accountId: 'account' } },
    } }, false, runId);
    expect(started, JSON.stringify(started)).toMatchObject({ state: 'waiting_for_review' });
    const held = h.store.list().filter(row => row.lifecycle === 'waiting_for_review');
    expect(held).toEqual([expect.objectContaining({ blockId: 'confirm-open-pr' })]);
    expect(questions).toEqual([]);
    expect(h.scmRequests).toEqual([]);
    const [wait] = held;
    if (!wait) throw new Error('Missing PR risk review');
    await h.store.commitFact({ key: wait.key, lifecycle: 'completed',
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });

    const outcome = await h.runRetained(runId);
    if (policy === 'ask') {
      expect(outcome).toMatchObject({ state: 'paused', reason: 'approval_required' });
      expect(questions).toEqual([actionId]);
      expect(h.scmRequests).toEqual([]);
    } else {
      expect(outcome).toMatchObject({ state: 'succeeded', finalOutput: { pullRequest: { url: 'https://example.test/pr/1' } } });
      expect(questions).toEqual([]);
      expect(h.scmRequests).toHaveLength(1);
    }
  });
  it('reports the created PR and the remedy when attachment to its origin Session fails', async () => {
    const attachPullRequest = vi.fn(async () => { throw new Error('Attachment transport unavailable'); });
    const h = harness({ opinion: 'agree', actionsSettings: allowedPrAction, attachPullRequest });
    const run = await h.run(builtin('open-a-pull-request'), { base: 'main', title: 'PR', body: 'Details' });
    const url = 'https://example.test/pr/1';
    const remedy = 'Link the existing pull request to this Session.';
    expect(h.scmRequests).toEqual([expect.objectContaining({ input: expect.objectContaining({ cwd: '/repo', base: 'main', title: 'PR', body: 'Details' }) })]);
    expect(attachPullRequest).toHaveBeenCalledExactlyOnceWith({ kind: 'attach', sessionId: 'origin',
      pullRequest: { repository: 'acme/repo', number: 1 } }, expect.anything());
    const output = { success: true, result: 'created', pullRequest: { url },
      outcome: { kind: 'effect_applied_with_warning', effect: { kind: 'pull_request', url }, message: expect.stringContaining(remedy) } };
    expect(run).toMatchObject({ state: 'succeeded', finalOutput: output, finalResult: { result: { kind: 'json', value: output } } });
    if (!run.finalResult) throw new Error('Missing PR final result');
    const recipient = composeWorkflowRunWorkerUpdateV1({ run: { id: 'builtin-run', state: 'succeeded', attentionRequired: false },
      finalResult: run.finalResult });
    expect(recipient?.result).toContain(url);
    expect(recipient?.result).toContain(remedy);
  });
  it('opens no PR when the person stops after the second opinion disagrees', async () => {
    let stopRequested = false;
    const h = harness({ opinion: 'disagree', actionsSettings: allowedPrAction,
      readRunControl: async () => stopRequested ? 'cancel_requested' : 'running' });
    const snapshot = await accepted(builtin('open-a-pull-request'), { base: 'main', title: 'PR' }, false);
    expect(await h.runAccepted(snapshot, false)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.scmRequests).toEqual([]);

    stopRequested = true;
    expect(await h.runAccepted(snapshot, false)).toMatchObject({ state: 'cancelled' });
    expect(h.scmRequests).toEqual([]);
  });
  it('opens exactly one PR when the person continues after the second opinion disagrees', async () => {
    const h = harness({ opinion: 'disagree', actionsSettings: allowedPrAction });
    const snapshot = await accepted(builtin('open-a-pull-request'), { base: 'main', title: 'PR' }, false);
    expect(await h.runAccepted(snapshot, false)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.scmRequests).toEqual([]);

    const held = h.store.list().find(row => row.blockId === 'confirm-open-pr' && row.lifecycle === 'waiting_for_review');
    if (!held) throw new Error('Missing PR risk review');
    await h.store.commitFact({ key: held.key, lifecycle: 'completed',
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
    expect(await h.runAccepted(snapshot, false)).toMatchObject({ state: 'succeeded' });
    expect(h.scmRequests).toHaveLength(1);
  });
  it('links the opened PR to the origin Session', async () => {
    const attachPullRequest = vi.fn(async () => ({ kind: 'attached' as const, bindingId: 'binding-one' }));
    const h = harness({ opinion: 'agree', actionsSettings: allowedPrAction, attachPullRequest });
    expect(await h.run(builtin('open-a-pull-request'), { base: 'main', title: 'PR' })).toMatchObject({ state: 'succeeded' });
    expect(h.scmRequests).toHaveLength(1);
    expect(attachPullRequest).toHaveBeenCalledExactlyOnceWith({
      kind: 'attach', sessionId: 'origin', pullRequest: { repository: 'acme/repo', number: 1 },
    }, expect.anything());
  });
  it('repairs through Builder session turns and preserves the final check behind the Wait', async () => {
    const seed = getWorkflowStarterExamplesV1().find((item) => item.key === 'repair-until-it-passes');
    if (!seed) throw new Error('Missing repair seed');
    let checks = 0;
    const h = harness({ session: (id) => id === 'check' ? { passed: ++checks === 2, failures: checks === 2 ? '' : 'test failure' } : 'fix' });
    expect(await h.run(seed.definition, { request: 'Repair it', maxAttempts: 4 }, false)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.events).toEqual(['fix', 'check', 'fix', 'check']);
    expect(h.store.list().filter((row) => row.blockId === 'check').map((row) => row.result)).toEqual([
      { passed: false, failures: 'test failure' }, { passed: true, failures: '' },
    ]);
  });
});
