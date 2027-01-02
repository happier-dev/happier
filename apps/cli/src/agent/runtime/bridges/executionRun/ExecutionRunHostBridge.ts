import { projectExecutionRunAround, type ExecutionRunAroundRequest } from './projectExecutionRunAround';
import type { SessionTurnHelpersOutV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { PrepareExecutionRunWorkspaceTarget } from './executionRunTypes';
import { shouldReopenAfterPersonalProviderCredentialRefusal } from '@/providers/lifecycle/shouldReopenAfterPersonalProviderCredentialRefusal';
import { createPersonalSessionModelSelection, isSessionModelRefSourceBound, projectSessionModelRefToExecutionModelSelection, readSessionModelRefProviderConnectionId, type PersonalSessionModelRef, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { describeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createHelperQuietDeadline, type HelperQuietEvidence } from '@/agent/runtime/session/activity/helperQuietDeadline';
import { composeExecutionRunQuietWorkerUpdate } from './executionRunWorkerUpdate';
import { readMachineIsolationPolicyV1, readMachineIsolationV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import {
  projectStoredAccountLeveledSettingsV1,
  resolveManagedAgentSandbox,
  type ManagedSessionDefaultsContext,
} from '@happier-dev/protocol/teams/managedDefaults';
import { expandHomeDirPath, isHomeDirPath } from '@/utils/path/expandHomeDirPath';
import type { ExecutionRunNativeOperation } from '@/daemon/agentRuntime/executionRunNativeOperation';
import { admitAgentIsolationLaunchForHost } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { resolveDetachedRunManagedDefaults } from './resolveDetachedRunManagedDefaults';
import { readAdmittedHelperQuietInterval, loadAttachedRunManagedDefaults } from './resolveHelperQuietInterval';
import { evaluateNativeForkEligibility } from '@happier-dev/agents/session/controls/nativeForkEligibility';
import { readProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { readAgentSessionCapabilities, readAgentNativeSandboxCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { normalizeExecutionRunSendDelivery, readExactInFlightRunInputRefusal } from './turnDelivery';
import { resolveExecutionRunInputAuthority } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { FollowPolicyV1Schema, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { findReasoningEffortOption } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { ExecutionRunOutputObservation } from '@happier-dev/protocol/reviews/reviewNarration';
import { hasExplicitReviewRunnerBindingV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { readExecutionRunOfferedModel, usesExecutionRunProviderModel } from './structuredOutputAdmission';
import { canReadStartedSessions, isExecutionRunInRequesterAccountScope, isInstalledAccountExecutionRun, isScopedDetachedRunAuthorization, isSideQuestionForAnotherAccount, isUnnamedOwnerExecutionRun, readOwnRunSessionStarter, resolveExecutionRunLaunchAuthority, resolveExecutionRunRequesterAccountId } from './requesterScope';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { buildExecutionRunProfileStartParams, readExecutionRunScmRequesterAccountId, runWithScmExecutionRunAccountScope } from './profileStart';
import { hasUnstoredReviewFindings, materializeReviewFindings, readReviewFindingsMaterializationError, writesOwnReviewResult } from './materializeReviewFindings';
import { createMemberScmComparisonOperations } from '@/scm/rpc/memberScmComparison';
import { applyExecutionRunListRequest } from '@/session/services/applyExecutionRunListRequest';
import { readSessionAttachmentDescriptorsV1 } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { EXECUTION_RUN_RECOVERY_ATTACHMENT_REFUSAL_V1 } from '@happier-dev/protocol/actions/actionRefusalDiagnostic';
import { SESSION_ATTACHMENT_UPLOAD_STRUCTURED_INPUT_PROVENANCE_KIND } from '@happier-dev/protocol/runtime/input/imageInputV1';
import { resolveStructuredInputProviderDispatchContext } from '@/agent/runtime/turns/resolveStructuredInputProviderContext';
import {
  bindSessionComposerAttachmentDispatchResolver,
  isStructuredInputPreparationPending,
  readStructuredInputPreparationFailure,
} from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
import {
  HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1,
  hasRawSessionAttachmentSelectionV1,
  readAdmittedHappierStructuredInputV1FromMeta,
} from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { admitSessionStructuredInputV1, readAdmittedSessionMediaInputForDispatchV1, SessionStructuredInputAdmissionError } from '@/session/services/admitSessionStructuredInputV1';
import { projectRawIngressSessionAttachmentsV1 } from '@/session/attachments/projectRawIngressSessionAttachmentsV1';

import {
  type ExecutionRunHostRuntime,
  type ExecutionRunHostRuntimeEvent,
  type ExecutionRunNativeInputContext,
} from './executionRunHostRuntime';
import { RUNNER_REPLACEMENT_RUN_LIST_REQUEST } from './executionRunBridgeContract';
import type {
  ExecutionRunHistoryDeleteResult,
  ExecutionRunInputTurnWaitResult,
  ExecutionRunObservedInputTurn,
  ExecutionRunPermissionResponseBridgeResult,
  ExecutionRunPermissionCompletionInput,
} from './executionRunBridgeContract';
import { resolveNativePermissionChoice, resolvePlainNativePermissionChoice } from '@/agent/permissions/nativePermissionChoice';
import type { ACPMessageData, ACPProvider } from '../../../../api/session/sessionMessageTypes';
import type { StreamedTranscriptWriterSession } from '../../../../api/session/streamedTranscriptWriter';
import type { ExecutionBudgetRegistry } from '../../../../daemon/executionBudget/ExecutionBudgetRegistry';
import { buildBackendTargetKey } from '@happier-dev/protocol/backends/targets/backendTargetRef';
import { parseBackendTargetKeyV2, readBackendTargetRefV2, resolveBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ExecutionRunApprovalProfileSetInputSchema, ExecutionRunScmDiffSummaryInputV1Schema, SessionTitleTaskInputV1Schema, readExecutionRunBackgroundTaskIdV1 } from '@happier-dev/protocol/execution/runs/startRequest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createRunSignInRequiredFailure, matchesScopedWorkProof, readClaimedWorkflowBootstrap, type DetachedWorkProof } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { createActionExecuteFailureError, isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { refuseExecutionRunStartOutsideCallerGrantV1 } from '@happier-dev/protocol/actions/executor/executionRuns';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isAdmittedReviewStartBindingV1, isPlainRestrictedReviewNewRoundBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { resolveAccountSettingsScopeKeyForAccount } from '@/settings/accountSettings/accountSettingsScopeKey';
import { EXECUTION_RUN_PARENT_SELECTION_UNAVAILABLE_MESSAGE, crewRowNamesOwnSelection,
  executionRunChildSelectionParentRead, isExecutionRunNativeAutomaticModelSelection, readExecutionRunAppliedParentModelId, resolveExecutionRunAgentDefaultSelection, resolveExecutionRunChildSelection, type ExecutionRunAppliedParentSelection, type ExecutionRunAppliedParentSelectionReader, type ResolvedExecutionRunChildSelection } from './runtime/openInputs';
import type { AcpConfigOptionOverridesV1, BackendTargetRefV1, ConnectedServiceBindingsV2, ExecutionRunConnectedServicesLaunchV1, ExecutionRunUserTranscriptDirective, ExecutionRunBridgeLifecycleHookEventIdV1, ExecutionRunListRequest, ExecutionRunListResponse, ExecutionRunPublicState, ExecutionRunStartRequest, ExecutionRunResultContractV1, TeamCredentialProviderModelSelectionV1, SessionRunPromptReadActionIdV1, SessionRunPromptContextV1, SessionInputCausalPermissionAuthorityV1, SecretReferenceOverlayV1 } from '@happier-dev/protocol';
import { SessionRunPromptContextV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import {
  assertSessionInputStartedWorkReturnV1,
  buildTrustedHostSessionInputAdmissionV1,
  deriveStartedExecutionRunHandoverLocalIdV1,
  deriveStartedWorkflowReturnLocalIdV1,
  readSessionInputCausalPermissionAuthorityV1,
  readSessionInputAuthority,
  type SessionInputAdmissionReceiptV1,
  type SessionInputRequest,
  type SessionInputReturnedAnswerV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { executionRunPermissionIntentV1, executionRunPermissionModeFromSessionModeV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { isVerifiedRunPersonInput, resolveWorkerReportHold } from '@/session/services/transcript/typedSender';
import { WORKER_UPDATE_META_KIND_V1 } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { renderSessionInputContextBlockV1, renderSessionInputContextPromptV1, renderWorkerUpdatePromptBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { isSessionProviderInputOutcomeTerminal, type DurableProviderInputAcceptanceV1, type SessionProviderInputOutcome } from '@happier-dev/agent-session-host/providerInputOutcome';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { readActionCompletionRunObservationV1, isActionCompletionRunObservationPendingV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { listSecretReferenceOverlayV1BindingNames } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { refuseSavedSecret } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { readRetainedCrewRunSetupV1 } from '@happier-dev/protocol/sessions/crews/crewRowStartAvailabilityV1';
import { readWorkflowStepStartContentV1, describeWorkflowStepProviderRefusalV1, selectRunStartEnvironmentV1, selectWorkflowStepProviderV1, type RunStartEnvironmentV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { EXECUTION_RUN_HANDOVER_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, SIDE_QUESTION_PROMOTE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { readWorkflowRunLaunchProfileV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import { VoiceAgentError, VoiceAgentManager } from '../../../voice/agent/VoiceAgentManager';
import type {
  SessionExecutionRunBrokerAuthorityRequestV1,
  SessionExecutionRunBrokerAuthorityResponseV1,
} from '@happier-dev/protocol';
import { resolveCliVoicePromptPreparation } from '../../../prompts/library/resolveCliVoicePromptStackBlocks';
import { startsEncryptedForeignRunV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { listDisabledActionIdsForSurface } from '@/settings/actionsSettings';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import type { VoicePromptPreparation } from '../../../voice/agent/voiceAgentTypes';
import { configuration } from '../../../../configuration';
import {
  type ExecutionRunActionParams,
  type ExecutionRunActionResult,
  type ExecutionRunManagerStartParams,
  type AttachRetainedRunSessionInput,
  type RetainedRunSessionInputAttachment,
  type ExecutionRunStartResult,
  type ExecutionRunState,
} from './executionRunTypes';
import { reviewScopeForInput } from '@happier-dev/protocol/reviews/reviewEngines';
import type { ExecutionRunIntentProfile, ExecutionRunProfilePrepareStartParams, ExecutionRunStructuredMeta } from '@/agent/executionRuns/profiles/ExecutionRunIntentProfile';
import type { ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import type { ExecutionRunBackendController, ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { readBackendResumableRuntimeId } from '@/agent/executionRuns/controllers/types';
import {
  buildExecutionRunProfileCatalog,
  resolveExecutionRunIntentProfile,
  resolveExecutionRunIntentProfileFromCatalog,
  resolveExecutionRunProfileSelectionForAgent,
  type ExecutionRunProfileContributionCatalog,
} from '@/agent/executionRuns/profiles/intentRegistry';
import { createExecutionRunBridgeRuntime } from './createExecutionRunBridgeRuntime';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { ExecutionRunConnectedAccountProviderLaunch, ExecutionRunProviderLaunchServices, ExecutionRunTeamCredentialProviderBindingPreparer } from './runtime/providerLaunch';
import type { ExecutionRunManagedProviderEndpointPreparer } from './runtime/managedProvider';
import type { ResolveManagedProviderPurposeBindingIntent } from '@/providers/managed/resolvePurposeBindingSnapshot';
import type { ProviderRuntimeModelProjectionReader } from '@/providers/spawn/runtimeCatalog';
import type { ExecutionRunConnectedServicesSelectionReport } from './runtime/create';
import { withExecutionRunHostRuntimeCleanup } from './hostRuntime/cleanup';
import { readStoredCredentials } from '@/persistence';
import { admitOwnMachineAccount, isSignedInOnAnotherAccountsMachine } from '@/daemon/sessionEncryption/ownMachineAccountKeys';
import { createDirectCredentialWithdrawalError, SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import { createLazyExecutionRunHostRuntime } from './hostRuntime/lazy';
import { borrowExecutionRunRuntimeTurn } from './hostRuntime/borrowedTurn';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { ExecutionRunHandoverInputSchema } from '@happier-dev/protocol/actions/specs/executionRuns';
import { WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { resolveSessionMessageAdmissionTimeoutMs } from '@/session/transport/shared/sessionTimeouts';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { deriveStartedSessionTurnReturnLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { createStartedSessionReturnObserver } from './startedSessionReturns';
import { buildSessionTranscriptRetrievalInvocation } from '@/agent/tools/happierTools/runtime/buildSessionTranscriptRetrievalInvocation';
import { readBackgroundRunTaskChoice, readLlmTaskRunnerCandidatesOnThisMachine, resolveLlmTaskRunnerOnThisMachine } from '@/agent/executionRuns/tasks/llmTaskRunner';
import { projectLlmTaskRunnerResolutionWireV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';
import { createUsageObservationPublisher } from '@/usage/createUsageObservationPublisher';
import type { EphemeralExecutionRunTextPromptStartAction } from './runtime/textPrompt';
import { readRestrictedReviewTurnBindingV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { readRequesterAccountActionTransportContext, readRequesterAccountActionContext, readRunRequesterAuthorization, readScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { hasInstalledRuntimeAccountCustody, isCustodianRequesterAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import {
  createExecutionRunSnapshotLease,
  executionRunContributionSnapshotUnavailable,
} from './contributionSnapshotLease';
import { readExecutionRunAppliedChildSelection, resolveExecutionRunResumeBackendOptions } from './resolveExecutionRunResumeBackendOptions';
import { readExecutionRunWorkflowObservationSink, type ExecutionRunWorkflowObservationSink } from './executionRunWorkflowObservation';
import {
  cancelVoiceAgentTurnStream,
  commitVoiceAgentUserTranscript,
  readVoiceAgentTurnStream,
  startVoiceAgentTurnStream,
} from './voiceAgentTurnStreams';
import { sendBackendLongLivedRun, type ExecutionRunSendAdmission } from './send/backendLongLivedPrompt';
import { joinFinishedTurnPublication, stopExecutionRun } from './executionRunStop';
import { applyExecutionRunAction } from './executionRunApplyAction';
import { getExecutionRunAvailableActionIds } from './availableActionIds';
import { executeBoundedBackendRun } from './bounded/loop';
import { ensureExecutionRun, type ExecutionRunEnsureResult } from './ensureExecutionRun';
import { captureExecutionRunResumeMaterialization, type ExecutionRunResumeMaterializationAuthority } from './resumeBackendController';
import { applyReviewWalkthroughAction, applyReviewExplainFindingsAction, type ReviewNarrationInputAdmission } from './reviewNarrationAction';
import { readEffectiveReviewFindings } from '@/agent/reviews/normalize/readEffectiveReviewFindings';
import { readRetainedReviewFindings } from '@/agent/reviews/normalize/readRetainedReviewFindings';
import { explicitExecutionRunReportStop, finishExecutionRun, type ExecutionRunReportArtifacts } from './finishExecutionRun';
import { shouldWakeParentForExecutionRunUpdate } from './executionRunWorkerUpdate';
import { abortExecutionRunReportPublication, cancelExecutionRunController, isExecutionRunControllerCurrent, requestExecutionRunOwnedProcessStop, settleExecutionRunController } from './settleExecutionRunController';
import { createNativeProcessCustodyForHost } from '@/plugins/runtime/invocation/services/exec';
import {
  createExecutionRunOccurrenceWitnessRegistry,
  projectExecutionRunInputTurns,
  readExecutionRunInputOccurrenceId,
  type ExecutionRunOccurrenceWitnessReaderV1,
  type RegisterExecutionRunOccurrence,
} from './runOccurrenceWitness';
import { readExecutionRunStartLimits } from './rolePolicy';
import { limitAgentStartToCallerV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import type { AgentStartCallerLimitsV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import type { ExecutionRunAdmittedPendingInputV1 } from '@/api/session/client/transport/sessionClientInteractionApi';
import { refuseExecutionRunInputOutsideTokenLimits } from './callerLimits';
import { createExecutionRunPendingInputConsumer, type ExecutionRunPendingInputConsumer } from './pending/executionRunPendingInputConsumer';
import { createRetainedExecutionRunInputDelivery, findExecutionRunReturnSource, findStartedSessionReturnSource, observeRetainedExecutionRunTurns, readRetainedExecutionRunInputTextReservation } from './pending/retainedExecutionRunInputDelivery';
import { publishExecutionRunTurn } from './publishExecutionRunTurn';
import { resolveAgentDisplayTitle } from '@/agent/catalog/agentDisplayTitle';
import { createRuntimeFailureTranscriptProjector } from '@/agent/runtime/session/transcripts/runtimeFailureTranscript';
import { commitRuntimeTurnCancellationMarker, commitRuntimeTurnFailureMarker, projectRuntimeTranscriptEvent } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { isSessionScopedRuntimeTranscriptEvent } from '@happier-dev/agent-session-host/runtimeTranscriptScope';
import { buildExecutionRunResultContractPrompt } from '@happier-dev/protocol/execution/runs/resultContract';
import { projectExecutionRunTranscriptBody, resolveExecutionRunPageOutput } from './sidechainStreamText';
import {
  acknowledgeExecutionRunWorkerUpdate,
  handoverRetainedExecutionRunResult,
  deleteRetainedExecutionRunHistory,
  notifyDetachedExecutionRunChanged,
  openFiniteReviewWork,
  prepareMemberFiniteReviewWork,
  readExecutionRunWorkerUpdateSuccessor,
  readPendingExecutionRunWorkerUpdates,
  readRetainedExecutionRunRecord,
  retainExecutionRunStartedSession,
  updateRetainedExecutionRunStartedSession,
  retainExecutionRunWorkerUpdate,
  reconcileRetainedExecutionRunRecord,
  reconcileRetainedExecutionRunRecords,
  releaseRetainedExecutionRunHost,
  retainExecutionRunState,
  writeExecutionRunMarker,
  subscribeToRetainedExecutionRunExpiry,
  type RetainedExecutionRunWorkerUpdate,
  readRetainedExecutionRunTranscript,
} from '@/daemon/executionRunRegistry';
import type {
  HostContextOnlySourceInput,
  PreparedWorkerContextItem,
} from '@/agent/runtime/session/contextOnly/hostContextOnlyInput';
import {
  deriveExecutionRunIdFromActionRequestId,
  markExecutionRunStartFailure,
  omitExecutionRunRoleCompositionContext,
  projectExistingExecutionRunStartResult,
  resolveExecutionRunNotifyParent,
  resolveExecutionRunStartIdentity,
  startExecutionRun,
} from './startExecutionRun';
import { cancelCurrentExecutionRunTurn } from './cancelCurrentExecutionRunTurn';
import type { DetachedExecutionRunTranscriptChanged, ExecutionRunTranscriptPublisher } from './executionRunTranscriptPublisher';
import { buildExecutionRunTranscriptCall, buildRetainedExecutionRunTranscriptResult, createDetachedExecutionRunTranscriptPublisher, detachedExecutionRunAnswerId, shouldPublishExecutionRunTranscriptMarker } from './executionRunTranscriptPublisher';
import { readNativeRuntimeActivity } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { enqueueExecutionRunMarkerWrite, projectExecutionRunTerminalMarker, writeExecutionRunActivityMarker, type ExecutionRunActivityMarkerOptions } from './activityMarkers';
import type { ExecutionRunHostBridgeContract, ExecutionRunHostDisposeReason, ExecutionRunIngressStartParams, ExecutionRunRequestedStartParams, ExecutionRunStartCaller } from './executionRunBridgeContract';
import { resolveExecutionRunRequester, readExecutionRunWorkAuthority, narrowWorkAuthority, withWorkSource } from './takeExecutionRunInput';
import type { ExecutionRunRequestedBy } from './executionRunTypes';
import { EXECUTION_RUN_HOST_LOSS_OCCURRENCE_PREFIX, isExecutionRunResultSettled, isRestingExecutionRunAfterHostLoss, projectIdleEndedExecutionRun, projectInterruptedExecutionRun, readRetainedExecutionRunStarter, type RetainedExecutionRunRecord } from './retainedState';
import { areExecutionRunBackendTargetsEqual, resolveExecutionRunCanonicalBackendTargetKey, resolveExecutionRunRuntimeBackendId, resolveExecutionRunRuntimeBackendTarget } from './backendTargets';
import {
  bindExecutionRunInputPermissionStore,
  createStandaloneExecutionRunPermissionStore,
  readExecutionRunPermissionResponseFromDispatch,
  observeExecutionRunPermissionStore,
  readExecutionRunPermissionResponseTargetFromDispatch,
  type ExecutionRunParentSessionPermissionResponseTarget,
  type ExecutionRunPermissionRequestStore,
  type ExecutionRunPermissionRequestStoreProvider,
} from './executionRunPermissionResponseTarget';
import type { AgentStateResponseTargetDispatch, ExecutionRunRequestTurn } from '@/agent/permissions/agentStateRequestStore';
import { readExecutionRunParentSessionPermissionResponseTarget } from '@/agent/executionRuns/policy/executionRunPermissionInteractionPolicy';
import { buildRunScopedExecutionPermissionRequestId, isOccurrenceApproval } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { isAgentStructuredQuestionRequest, isExecutionRunWaitQuestion } from '@/agent/permissions/requestKind';
import { normalizeStructuredQuestionPermissionAnswers, readStructuredQuestionPermissionQuestions, type LiveQuestionAnswer } from '@/agent/permissions/structuredQuestionAnswers';
import { emitBridgeLifecycleHookEventBestEffort } from '@/agent/runtime/bridges/_shared/emitBridgeLifecycleHookEventBestEffort';
import { POOL_WITHOUT_ACCOUNT, describePoolWithoutAccountV1 } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { createExecutionRunCodedError, createExecutionRunDiagnosticError, EXECUTION_RUN_ACCOUNTS_CHANGED, projectExecutionRunError, markExecutionRunStartPreparationFailure, readExecutionRunErrorCode, readTeamCredentialRefusalAnswer } from './errors';
import { readUnfinishedExecutionRunTurnResult } from './turnResult';
import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistryTypes';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type {
  ExecutionRunHostRunScopeBinding,
  NativeAgentSessionInteractionHostBinding,
  NativeAgentSessionRunTranscriptTarget,
} from '@/agent/runtime/registry/engineRegistryTypes';
import { runWithExecutionRunTranscriptCustody, createExecutionRunTranscriptProjection } from './messages/sessionStateEmission';
import { isCommittedTranscriptAdmissionSatisfied } from '@happier-dev/agent-session-host/transcriptPort';
import { joinStreamedAnswersToTranscript, writeTranscriptAnswerByHost } from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';
import { createExecutionRunTranscriptCustodyError, awaitHomeUntilExecutionRunEnds, endExecutionRunHomeDeliveryWait, isExecutionRunTranscriptCustodyError, readExecutionRunAnswerAdmission } from './executionRunTranscriptPublisher';
import { logger } from '@/ui/logger';
import { redactTranscriptSecrets, registerSessionTranscriptSecret, runInExecutionRunTranscriptSecretScope } from '@/api/session/client/transport/transcriptSecretRedaction';
import type { AccountSettingsSnapshotResolver } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveExecutionRunLifecycle, resolveExecutionRunReturnAction } from './resolveExecutionRunLifecycle';
import { readTurnSourceInput } from '@happier-dev/agent-session-host/runtimeTurnAdmissionWitness';
import { publishSessionWorkflowOriginInvalidation } from '@/agent/runtime/session/follow/sessionFollowWakeSignal';
import type { WorkflowRunReturnOffer } from '@/agent/runtime/session/contextOnly/workflowOriginInput';
import { resolveWorkerReturnRecipient, type StartedByV1 } from '@happier-dev/protocol/sessions/relations/startedByV1';
import type { PendingMessageRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { hasRestingExecutionRunInputTurn, isExecutionRunWaitingForUsageLimit, projectExecutionRunPublicState, projectExecutionRunStateForRequester, readBackendExecutionRunTurnInFlight, readExecutionRunTurnInFlight, readExecutionRunUsageLimitWait, type ExecutionRunPublicStateUpdateOptions } from './publicState';
import { ExecutionRunPermissionOfferSchema, ExecutionRunQuestionOfferSchema, isExecutionRunActive,
  type ExecutionRunGetResponse } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { readExecutionRunAttentionRequestIds } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { assertRequiredMachineSecrets, readLaunchSecretReferenceOverlayEnvironment } from '@/settings/secrets/secretReferenceOverlay';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { prepareProviderSettingsForCli } from '@/providers/settings/hydrate';
import { readHeldWorkflowStartEnvironments, selectHeldWorkflowStepProvider, withRunProviderCredentials } from '@/daemon/workflows/heldWorkflowStepSession';
import { readInstallationIdentityIfExists } from '@/daemon/identity/store';
import type { ReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { readWorktreeChangeFingerprint } from '@/scm/readWorktreeChangeFingerprint';
import { createExecutionRunProjectSetup, createExecutionRunProjectSetupOperationOwner, readExecutionRunProjectSetupSnapshot,
  settleExecutionRunProjectSetup } from './executionRunProjectSetup';
import type { ExecutionRunProjectLaunchContext } from '@/agent/runtime/registry/engineRegistryTypes';
import { appendExecutionRunControllerHostBarrier } from '@/agent/executionRuns/controllers/failureSignal';
import { EXECUTION_RUN_REPLY_REFUSALS_META_KEY, fulfillExecutionRunInputReply, isExecutionRunCommittedAssistantResult, observeExecutionRunCommittedReply } from './messages/sessionMessageReply';

type ExecutionRunProfileCatalogResolution = Readonly<{
  profileCatalog: ExecutionRunProfileContributionCatalog;
  engineRegistry: ResolvedCliEngineRegistry;
  release?: () => Promise<void>;
  providerLaunch?: ExecutionRunProviderLaunchServices;
  readNativeOfferedModel?: ExecutionRunManagerStartParams['readNativeOfferedModel'];
  nativeModelRegistry?: ResolvedContributionRegistry;
  prepareWorkspaceTarget?: PrepareExecutionRunWorkspaceTarget;
}>;

async function awaitExecutionRunObservation<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await promise;
  signal.throwIfAborted();
  let onAbort!: () => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason ?? new Error('Execution run wait cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    return await Promise.race([promise, cancelled]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * One host-authored prompt projection for a retained Session-owned Run.
 * Launch provenance and advertised reads are descriptive only; Action calls
 * still re-enter their canonical policy, authority, and currentness owners.
 */
export function buildExecutionRunSessionPromptContext(params: Readonly<{
  sessionId: string;
  launchOrigin?: ExecutionRunStartRequest['launchOrigin'];
  supportedReadActions: readonly SessionRunPromptReadActionIdV1[];
}>): SessionRunPromptContextV1 {
  const origin = params.launchOrigin?.kind === 'discussion'
    ? {
        kind: params.launchOrigin.kind,
        serverId: params.launchOrigin.serverId,
        discussionId: params.launchOrigin.discussionId,
        messageIds: params.launchOrigin.messageIds,
      }
    : null;
  return SessionRunPromptContextV1Schema.parse({
    kind: 'happier_session_run',
    sessionId: params.sessionId,
    ...(origin ? { origin } : {}),
    supportedReadActions: params.supportedReadActions,
  });
}

type ExecutionRunRuntimeCreateOptions = Readonly<{
  reviewVerification?: ExecutionRunManagerStartParams['reviewVerification'];
  backgroundTaskDirect?: true | 'voice_auto';
  runnerAgentTarget?: import('@happier-dev/protocol').AgentExecutionTargetV1;
  nativeSandbox?: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionConfigurationSnapshot['nativeSandbox'];
  functionTools?: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionOpenRequest['functionTools'];
  projectLaunchContext?: import('@/agent/runtime/registry/engineRegistryTypes').ExecutionRunProjectLaunchContext;
  projectContext?: import('@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1').ProjectSessionDefaultsContextSelectionV1;
  projectSetupOperation?: import('@/workspaces/projectSetup/projectSetupExecution').ProjectSetupOperationContext;
  cwd?: string;
  runId?: string;
  controllerOccurrenceId?: string;
  callId?: string;
  sidechainId?: string;
  getPermissionRequestStore?: ExecutionRunPermissionRequestStoreProvider;
  backendId: string;
  backendTarget?: BackendTargetRefV1;
  permissionMode: string;
  workspaceWrites?: RoleWorkspaceWritesV1;
  workflowTriggerAsk?: true;
  modelId?: string;
  modelSelection?: PersonalSessionModelRef;
  teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  modelSelectionSource?: ResolvedExecutionRunChildSelection['modelSelectionSource'];
  secretReferenceOverlay?: SecretReferenceOverlayV1;
  /** First launch only: materialized before Run creation and retained only in this runtime closure. */
  secretReferenceEnvironment?: Readonly<Record<string, string>>;
  broughtPreset?: RunStartEnvironmentV1['launchProfile'];
  actionRequestAttributionV1?: ExecutionRunManagerStartParams['actionRequestAttributionV1'];
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  connectedServices?: ConnectedServiceBindingsV2 | null;
  providerConnectedServices?: ConnectedServiceBindingsV2;
  connectedServicesDefaultServiceIds?: readonly string[];
  start?: ExecutionRunBackendStartContext;
  engineRegistry?: ResolvedCliEngineRegistry;
  providerLaunch?: ExecutionRunProviderLaunchServices;
  onConnectedServicesSelection?: (selection: ExecutionRunConnectedServicesSelectionReport) => void | Promise<void>;
  onConnectedServicesRegistration?: (registration: ExecutionRunConnectedServicesLaunchV1) => void | Promise<void>;
  machineId?: string;
  resolveProvidersFeatureEnabled?: () => boolean | Promise<boolean>;
  resolveAccountSettingsSnapshot?: import('@/settings/accountSettings/activeAccountSettingsSnapshot').AccountSettingsSnapshotResolver;
}>;

/**
 * A guest's Review in their own Session brought its key, its sign-ins and its Role with one admission. Its follow-ups
 * and later rounds go on under that same admission, so it stays in this process with the Run. It is never written to disk.
 */
function keptReviewAdmission(run: ExecutionRunState): ExecutionRunState['executionAuthorization'] {
  return run.intent === 'review' && run.sessionId !== null && run.retentionPolicy === 'resumable' && run.executionAuthorization
    && isAdmittedReviewStartBindingV1(run.executionAuthorization.binding) ? run.executionAuthorization : undefined;
}

function bindRetainedRunProjectLaunch(
  launch: ExecutionRunProjectLaunchContext | undefined,
  authorization: NonNullable<ExecutionRunProjectLaunchContext['ingress']>['callerInputAuthorization'],
): ExecutionRunProjectLaunchContext | undefined {
  const ingress = launch?.ingress;
  return launch && ingress && authorization ? {
    ...launch,
    forRunLifetime: signal => {
      // Admission already selected the requester and Machine. Project/setup
      // consume that selection under the Run's signal. New Account reads
      // use the retained ports and their own credential checks.
      const isCurrent = async () => !signal.aborted;
      const bindActionContext = <T extends NonNullable<typeof ingress.localActionContext>>(context: T) => ({
        ...context, signal, externalActionExecutionAuthorization: authorization, callerInputAuthorization: authorization,
        verifyMachineAdmissionCurrent: isCurrent, operationProgress: undefined, operationOwnerUpdate: undefined,
        operationAcceptance: undefined, operationCancellation: undefined, operationReview: undefined,
      });
      return { ...launch, isCurrent, requester: undefined, operation: undefined,
        ingress: { ...bindActionContext(ingress),
          requesterSessionBootstrap: undefined,
          ...(ingress.localActionContext ? { localActionContext: bindActionContext(ingress.localActionContext) } : {}) },
        ...(launch.setupAutostart ? { setupAutostart: { ...launch.setupAutostart, callerInputAuthorization: authorization,
          context: bindActionContext(launch.setupAutostart.context) } } : {}) };
    },
  } : launch;
}

function isExecutionRunProfileCatalogResolution(
  value: unknown,
): value is ExecutionRunProfileCatalogResolution {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const resolution = value as Partial<ExecutionRunProfileCatalogResolution>;
  const engineRegistry = resolution.engineRegistry;
  const contributions = engineRegistry?.contributions;
  return Boolean(
    resolution.profileCatalog
    && engineRegistry
    && typeof engineRegistry.resolveForBackendId === 'function'
    && contributions
    && contributions.agentDefinitionsById instanceof Map,
  );
}

function readResumedRunEnvironment(run: ExecutionRunState | undefined, input: Readonly<{
  resume?: boolean | 'if_running';
  startEnvironment?: RunStartEnvironmentV1;
}>): RunStartEnvironmentV1 | undefined {
  const receipt = run?.launch?.startEnvironment?.receipt;
  return input.resume === true && receipt && input.startEnvironment?.receipt === receipt ? input.startEnvironment : undefined;
}

async function prepareExecutionRunManagerStartParams(
  { preparedReviewScmScope, ...params }: ExecutionRunManagerStartParams,
  cwd: string,
  profileCatalog: ExecutionRunProfileContributionCatalog,
  { engineRegistry, hasExplicitReviewRunnerBinding, replaySummaryExecution }: Readonly<{
    engineRegistry?: ExecutionRunProfileCatalogResolution['engineRegistry'];
    hasExplicitReviewRunnerBinding: boolean;
    replaySummaryExecution?: ExecutionRunProfilePrepareStartParams['replaySummaryExecution'];
  }>,
): Promise<ExecutionRunManagerStartParams> {
  const runtimeTarget = resolveExecutionRunRuntimeBackendTarget(params.backendTarget, engineRegistry?.contributions);
  if (runtimeTarget) params = { ...params, backendTarget: runtimeTarget };
  if (params.intent === 'review') {
    const selection = resolveExecutionRunProfileSelectionForAgent(profileCatalog, {
      intent: params.intent,
      agentId: resolveExecutionRunRuntimeBackendId(params.backendTarget),
      profileId: params.profileId,
      profileSourceCustody: params.profileSourceCustody,
      reviewScope: reviewScopeForInput(params.intentInput),
    });
    if (selection) params = { ...params, profileId: selection.profileId,
      ...(selection.profileSourceCustody ? { profileSourceCustody: selection.profileSourceCustody } : {}) };
  }
  const profile = resolveExecutionRunIntentProfileFromCatalog(
    profileCatalog,
    params.intent,
    params.profileId,
    params.profileSourceCustody,
  );
  const input = params.intentInput && typeof params.intentInput === 'object' && !Array.isArray(params.intentInput)
    ? params.intentInput as Readonly<Record<string, unknown>> : {};
  const offeredModel = (params.intent === 'scm_diff_summary'
    || (params.intent === 'review' && Array.isArray(input.outputs) && input.outputs.includes('walkthrough')))
    ? await readExecutionRunOfferedModel({ ...params, cwd, optionalCatalog: true }) : undefined;
  const startProfilePatch = await runWithScmExecutionRunAccountScope({
    admittedAccountId: params.admittedAccountId,
    requesterWorkAttributionV1: params.requesterWorkAttributionV1,
    executionAuthorization: params.requesterExecutionAuthorization ?? params.projectLaunchContext?.ingress?.callerInputAuthorization,
    workflowOriginSessionId: params.workflowOriginSessionId,
  }, () => profile.prepareStartParams?.({
    sessionId: params.sessionId,
    request: omitExecutionRunRoleCompositionContext(params) as unknown as ExecutionRunStartRequest,
    hasExplicitReviewRunnerBinding,
    ...(params.intent === 'voice_agent' ? { promptCredentials: params.promptCredentials, replaySummaryExecution } : {}),
    ...(preparedReviewScmScope ? { preparedReviewScmScope } : {}),
    ...(params.accountSettings ? { accountSettings: params.accountSettings } : {}),
    cwd,
    ...(offeredModel?.contextWindowTokens ? { contextWindowTokens: offeredModel.contextWindowTokens } : {}),
  }));

  const prepared: Record<string, unknown> = {
    ...(params as unknown as Record<string, unknown>),
    cwd,
    // A profile may name its own folder: a captured comparison is investigated in its saved copy.
    ...(startProfilePatch ?? {}),
    requesterWorkAttributionV1: params.requesterWorkAttributionV1,
    ...(offeredModel ? { nativeOfferedModel: offeredModel } : {}),
  };
  if (params.intent !== 'side_question') delete prepared.replay;

  return prepared as ExecutionRunManagerStartParams;
}

export type ExecutionRunHostBridgeOptions = Readonly<{
  restoreSavedTaskSettlement?: (run: ExecutionRunState) => ExecutionRunState['settleSavedTask'];
  readMachineMetadataSnapshot?: () => import('@happier-dev/protocol/machines/machineMetadataFieldV1').MachineMetadataFieldReadV1;
  admitStart?: (worker?: import('@/daemon/controlClient').DaemonExecutionRunWorker & {
    poolWorkerStart?: ExecutionRunManagerStartParams['poolWorkerStart'];
  }) => Promise<void>;
  settleStart?: (worker: import('@/daemon/controlClient').DaemonExecutionRunWorker) => Promise<void>;
  /** Installed host Account, captured by composition rather than supplied by a Run request. */
  runtimeAccountId?: string;
  parentProvider: ACPProvider;
  cwd: string;
  sendAcp: ExecutionRunTranscriptPublisher;
  streamedTranscriptSession?: StreamedTranscriptWriterSession;
  transcriptWriter?: Readonly<{
    appendUserTextCommitted?: (
      text: string,
      options: Readonly<{ localId: string; meta: Record<string, unknown> }>,
    ) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
    appendAssistantTextCommitted?: (
      text: string,
      options: Readonly<{ localId: string; meta: Record<string, unknown> }>,
    ) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
    commitVoiceAgentTranscriptTurn: (turn: Readonly<{
      turnId: string;
      user: Readonly<{ text: string; localId: string; meta: Record<string, unknown> }>;
      assistant: Readonly<{ text: string; meta: Record<string, unknown> }>;
    }>) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
  }>;
  onPublicStateUpdated?: (run: ExecutionRunPublicState) => void;
  onDetachedRunTranscriptChanged?: DetachedExecutionRunTranscriptChanged;
  onVoiceAgentWelcomed?: (run: ExecutionRunPublicState, welcomedEpoch: number) => void | Promise<void>;
  getNowMs?: () => number;
  boundedTimeoutMs?: number;
  maxTurns?: number;
  budgetRegistry?: ExecutionBudgetRegistry;
  getPermissionRequestStore?: ExecutionRunPermissionRequestStoreProvider | null;
  resolveAccountSettings?: () => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
  resolveRunReportPolicy?: (signal?: AbortSignal) => Promise<FollowPolicyV1>;
  resolveManagedPurposeBindingIntent?: ResolveManagedProviderPurposeBindingIntent;
  resolveManagedPurposeBindingIntentSelection?: import('@/providers/modelManagement/connectedAccountCatalog').ResolveManagedProviderPurposeBindingIntentSelection;
  managedProviderAccountAuthority?: import('@/plugins/runtime/providerBindings/runtimeTypes').ManagedProviderInvocationAccountAuthority | null;
  connectedAccountProviderLaunch?: ExecutionRunConnectedAccountProviderLaunch;
  readModelProjection?: ProviderRuntimeModelProjectionReader;
  prepareManagedEndpoint?: ExecutionRunManagedProviderEndpointPreparer;
  resolveVoicePromptPreparation?: (args: Readonly<{
    settings?: unknown;
    profileId?: string | null;
    sessionId?: string | null;
    workingDirectory?: string | null;
    signal?: AbortSignal;
  }>) => Promise<VoicePromptPreparation>;
  resolveProtectedVoicePromptPreparation?: (args: Readonly<{
    sessionId: string;
    /** The Run's recorded requester; it outlives the signed admission across host loss. */
    requesterAccountId?: string;
    authorization?: ExternalActionExecutionAuthorizationV1;
    signal?: AbortSignal;
  }>) => Promise<VoicePromptPreparation>;
  executionRunProfileCatalog?: ExecutionRunProfileContributionCatalog;
  resolveExecutionRunProfileCatalog?: (backendTarget?: ExecutionRunManagerStartParams['backendTarget'],
    runnerAgentTarget?: ExecutionRunManagerStartParams['runnerAgentTarget'], nativeRequester?: ExecutionRunManagerStartParams['nativeRequester'],
    pickedSecretNames?: readonly string[], scmRequesterAccountId?: string) =>
    | Promise<ExecutionRunProfileCatalogResolution>
    | ExecutionRunProfileCatalogResolution;
  happyHomeDir?: string;
  sessionInteractionHost?: NativeAgentSessionInteractionHostBinding;
  prepareRunTeamCredentialProviderBinding?: ExecutionRunTeamCredentialProviderBindingPreparer;
  reviewComments?: ReviewRunCommentService;
  reportArtifacts?: ExecutionRunReportArtifacts;
  checkConnectedServicesGenerationCurrent?: (input: Readonly<{
    runId: string;
    registration: ExecutionRunConnectedServicesLaunchV1;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{ current: boolean; refusal?: typeof POOL_WITHOUT_ACCOUNT; personalPoolChanged?: true }>>;
  /** Whose sharing of this directly lent model was withdrawn; null while it stands or when nobody could be asked. */
  readModelWithdrawal?: (input: Readonly<{
    model: Readonly<{ resourceId: string; teamId: string | null }>;
    /** Whose sign-in asks for a Run without a Session. Absent for this computer's own Account. */
    requester?: Readonly<{ credentials: Readonly<{ token: string }>; serverHttpBaseUrl: string }>;
    signal: AbortSignal;
  }>) => Promise<'team' | 'personal' | null>;
  machineId?: string;
  resolveProvidersFeatureEnabled?: () => boolean | Promise<boolean>;
  resolveAccountSettingsSnapshot?: import('@/settings/accountSettings/activeAccountSettingsSnapshot').AccountSettingsSnapshotResolver;
}>;

/** The Session's own host would answer with its owner's Agent. The asker's question runs outside the Session. */
const SIDE_QUESTION_RUNNER_UNAVAILABLE = {
  errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE',
  error: "A side question about another person's session runs on a computer you can use. Update Happier and ask again.",
} as const;

/**
 * Canonical execution-run host-bridge owner. The older March/plan-only
 * `AgentExecutionRunRuntimeBridge` / `createExecutionRunRuntimeBridge.ts` naming is superseded by
 * this class plus the shared execution-run runtime helpers it composes.
 */
type ExecutionRunTurnInput = Readonly<{
  message: string;
  inputActor?: import('@happier-dev/protocol/actions/actionActorV1').ActionActorV1;
  resume?: boolean;
  delivery?: unknown;
  localInputId?: string;
  requestLocalId?: string;
  resultContract?: ExecutionRunResultContractV1;
  structuredInput?: import('@happier-dev/protocol').HappierStructuredInputV1;
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  actionRequestId?: string;
  effectiveCallerPermissionMode?: string;
  senderLimits?: ExecutionRunNativeInputContext['senderLimits'];
  signal?: AbortSignal;
  permissionRequestStore?: ExecutionRunPermissionRequestStore;
  workflowObservationSink?: ExecutionRunWorkflowObservationSink;
  admittedRun?: ExecutionRunState;
  startEnvironment?: RunStartEnvironmentV1;
  projectLaunchContext?: ExecutionRunRuntimeCreateOptions['projectLaunchContext'];
  /** Session Pending custody, installed before the recovered bounded turn can emit output. */
  pendingInput?: Readonly<{
    input: ExecutionRunAdmittedPendingInputV1;
    acceptance: Promise<DurableProviderInputAcceptanceV1>;
    observe: (outcome: SessionProviderInputOutcome) => void;
  }>;
}>;
type StoppedRunClaims = Readonly<{ reopenedLocalId: string | undefined }>;
type PendingRunInputReturn = 'caller' | 'before_close' | StoppedRunClaims;
type ReturnLostClaims = boolean | StoppedRunClaims;

type InterruptedInputContinuation = 'resume' | 'restart_input';
type RequestedTurnInput = ExecutionRunTurnInput & Readonly<{
  requestedBy: ExecutionRunRequestedBy;
  /** Startup owns the authored first input, before the provider prompt is composed. */
  initialInputAlreadyPublished?: true;
  continuationAfterRestart?: InterruptedInputContinuation;
  interruptedInputIds?: readonly string[];
}>;

export type RetainedRunWaitRecovery = Readonly<{
  signal?: AbortSignal;
  resolveProjectLaunchContext?(record: RetainedExecutionRunRecord, signal: AbortSignal): Promise<ExecutionRunProjectLaunchContext | null>;
  wait(record: RetainedExecutionRunRecord, signal: AbortSignal): Promise<
    import('@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler').RestoredRunWaitResult
  >;
  cancel(runId: string): Promise<void>;
}>;

function isQueuedRunPersonMessage(row: Readonly<{ status: string; personMessageAt?: number }>): boolean {
  return row.status === 'queued' && row.personMessageAt !== undefined;
}

export class ExecutionRunHostBridge implements ExecutionRunHostBridgeContract {
  private retainedRunWaitRecovery?: RetainedRunWaitRecovery;
  private readonly restoredRunWaits = new Map<string, {
    lifetime: AbortController;
    permissionRequestStore?: ExecutionRunPermissionRequestStore;
  }>();
  readonly projectSetupOperations: ReturnType<typeof createExecutionRunProjectSetupOperationOwner>;

  private resolveRunProjectSetupOperation(runId: string, context?: ExecutionRunProjectLaunchContext) {
    const run = this.runs.get(runId);
    const controller = this.controllers.get(runId);
    if (!run || controller?.kind !== 'backend' || controller.cancelled) return undefined;
    if (run.projectSetup && 'context' in run.projectSetup && run.projectSetup.context.signal === controller.backend.getRuntimeLifetimeSignal()) return run.projectSetup.context;
    const ingress = context?.ingress;
    const accountId = context?.requester?.bootstrap.attribution.accountId ?? ingress?.machineAdmission?.actorAccountId
      ?? ingress?.callerInputAuthorization?.binding.accountId ?? run.requesterWorkAttributionV1?.accountId;
    const machineId = this.machineId ?? context?.requester?.bootstrap.attribution.machineId
      ?? ingress?.machineAdmission?.machineId ?? run.requesterWorkAttributionV1?.machineId;
    if (!accountId || !machineId) return undefined;
    const setup = createExecutionRunProjectSetup({ runId, scope: { accountId, machineId, ...(run.sessionId ? { sessionId: run.sessionId } : {}) },
      signal: controller.backend.getRuntimeLifetimeSignal(), readRun: () => this.runs.get(runId),
      publish: () => {
        this.emitPublicStateUpdated(runId);
        const current = this.runs.get(runId)?.projectSetup;
        const operation = current && readExecutionRunProjectSetupSnapshot(current);
        const binding = controller.workflowObservation;
        if (operation?.setupReview && binding) controller.pendingHostBarrier = appendExecutionRunControllerHostBarrier(controller,
          () => binding.sink.commit({ kind: 'project_setup', runId, localInputId: binding.localInputId, operation }),
          () => this.emitPublicStateUpdated(runId));
      } });
    this.runs.set(runId, { ...run, projectSetup: setup });
    return setup.context;
  }
  private readonly admitStart: ExecutionRunHostBridgeOptions['admitStart'];
  private readonly settleStart: ExecutionRunHostBridgeOptions['settleStart'];
  private readonly parentProvider: ACPProvider;
  private readonly cwd: string;
  private readonly sendAcp: ExecutionRunTranscriptPublisher;
  private readonly streamedTranscriptSession: StreamedTranscriptWriterSession | null;
  private readonly transcriptWriter:
    | Readonly<{
        appendUserTextCommitted?: (
          text: string,
          options: Readonly<{ localId: string; meta: Record<string, unknown> }>,
        ) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
        appendAssistantTextCommitted?: (
          text: string,
          options: Readonly<{ localId: string; meta: Record<string, unknown> }>,
        ) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
        commitVoiceAgentTranscriptTurn: (turn: Readonly<{
          turnId: string;
          user: Readonly<{ text: string; localId: string; meta: Record<string, unknown> }>;
          assistant: Readonly<{ text: string; meta: Record<string, unknown> }>;
        }>) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
      }>
    | null;
  private readonly getNowMs: () => number;
  private readonly boundedTimeoutMs: number | null;
  private readonly maxTurns: number | null;
  private readonly budgetRegistry: ExecutionBudgetRegistry | null;
  private readonly happyHomeDir: string | null;
  private readonly sessionInteractionHost: NativeAgentSessionInteractionHostBinding | null;
  private readonly readMachineMetadataSnapshot: ExecutionRunHostBridgeOptions['readMachineMetadataSnapshot'];
  private readonly prepareRunTeamCredentialProviderBinding: ExecutionRunTeamCredentialProviderBindingPreparer | null;
  private readonly reviewComments: ReviewRunCommentService | undefined;
  private readonly checkConnectedServicesGenerationCurrent: ExecutionRunHostBridgeOptions['checkConnectedServicesGenerationCurrent'];
  private readonly readModelWithdrawal: ExecutionRunHostBridgeOptions['readModelWithdrawal'];
  private readonly machineId: string | null;
  private readonly runtimeAccountId: string | undefined;
  private readonly restoreSavedTaskSettlement: ExecutionRunHostBridgeOptions['restoreSavedTaskSettlement'];
  private readonly resolveProvidersFeatureEnabled: ExecutionRunHostBridgeOptions['resolveProvidersFeatureEnabled'];
  private readonly resolveAccountSettingsSnapshot: ExecutionRunHostBridgeOptions['resolveAccountSettingsSnapshot'];
  private readonly resolveAccountSettings: ExecutionRunHostBridgeOptions['resolveAccountSettings'];
  private readonly resolveRunReportPolicy: ExecutionRunHostBridgeOptions['resolveRunReportPolicy'];
  private readonly resolveManagedPurposeBindingIntent: ExecutionRunHostBridgeOptions['resolveManagedPurposeBindingIntent'];
  private readonly resolveManagedPurposeBindingIntentSelection: ExecutionRunHostBridgeOptions['resolveManagedPurposeBindingIntentSelection'];
  private readonly managedProviderAccountAuthority: ExecutionRunHostBridgeOptions['managedProviderAccountAuthority'];
  private readonly connectedAccountProviderLaunch: ExecutionRunHostBridgeOptions['connectedAccountProviderLaunch'];
  private readonly readModelProjection: ExecutionRunHostBridgeOptions['readModelProjection'];
  private readonly prepareManagedEndpoint: ExecutionRunHostBridgeOptions['prepareManagedEndpoint'];
  /** Rebuildable projection of the marker owner's retained terminal completions. */
  private readonly quietDeadlines = new WeakMap<ExecutionRunBackendController, ReturnType<typeof createHelperQuietDeadline>>();
  private readonly workerUpdates = new Map<string, RetainedExecutionRunWorkerUpdate>();
  /** Taking consumes this process's wake offer. The report stays retained until acceptance. */
  private readonly takenWorkerUpdateWakes = new Set<string>();
  private readonly activeRunWaits = new Map<string, Set<Readonly<{ starter: StartedByV1 | undefined }>>>();
  private readonly workerUpdateWaiters = new Set<(sessionId: string) => void>();
  private workerUpdatePublisher: Readonly<{
    sessionId: string;
    publish: (input: Pick<PreparedWorkerContextItem, 'localId' | 'update'>) => Promise<void>;
  }> | null = null;
  private workerUpdateRecovery: Promise<void> | null = null;
  private workerUpdateAcknowledgements: Promise<void> = Promise.resolve();
  private readonly getPermissionRequestStore: ExecutionRunPermissionRequestStoreProvider | null;
  private readonly runs = new Map<string, ExecutionRunState>();
  private readonly detachedTranscriptPublishers = new Map<string, import('./executionRunTranscriptPublisher').DetachedExecutionRunTranscriptPublisher>();
  private readonly unsubscribeRetainedRunExpiry: () => void;
  private readonly unsubscribeHomeConnection: (() => void) | undefined;
  /** The Home refused this process's sign-in for good, so a finished answer has no receipt to wait for. */
  private readonly homeRefused = new AbortController();
  private retainedRunRecovery: Promise<void> | null = null;
  private readonly controllers = new Map<string, ExecutionRunController>();
  private readonly reportArtifacts: ExecutionRunHostBridgeOptions['reportArtifacts'];
  private readonly reportPublications = new Map<string, AbortController>();
  private readonly reportPublicationShutdown = new AbortController();
  private readonly startedSessionReturns: ReturnType<typeof createStartedSessionReturnObserver>;
  private readonly reopeningPendingInput = new Map<string, { localId: string; attached: boolean }>();
  private readonly boundedRecoveryInputs = new Map<string, {
    localId: string;
    startedWorkReturnAdmitted?: true;
    consumer?: ExecutionRunPendingInputConsumer;
  }>();
  private readonly markerWriteChains = new Map<string, Promise<void>>();
  private readonly terminalMarkerWritePromises = new Map<string, Promise<void>>();
  /** What an Agent streams and its own record both reach a Run through one target, which knows what is already written. */
  private readonly runTranscriptTargets = new Map<string, NativeAgentSessionRunTranscriptTarget>();
  /** Each Run's own transcript secret store: its launches register there, its writers mask with it. */
  private readonly runTranscriptSecrets = new Map<string, Map<string, number>>();
  private readonly runStateChangeWaiters = new Set<(runId: string) => void>();
  private readonly inputRefusalWaiters = new Set<(runId: string, localId: string, code: string) => void>();
  private readonly voiceAgentManager: VoiceAgentManager;
  private executionRunProfileCatalog: ExecutionRunProfileContributionCatalog;
  private readonly resolveExecutionRunProfileCatalogOption:
    | NonNullable<ExecutionRunHostBridgeOptions['resolveExecutionRunProfileCatalog']>
    | null;
  private readonly onPublicStateUpdated: ((run: ExecutionRunPublicState) => void) | null;
  private readonly onDetachedRunTranscriptChanged?: DetachedExecutionRunTranscriptChanged;
  private readonly publishedBackendReadiness = new WeakMap<ExecutionRunBackendController, boolean | undefined>();
  private readonly checkpointedHostWork = new WeakSet<ExecutionRunBackendController>();
  private readonly onVoiceAgentWelcomed: ((run: ExecutionRunPublicState, welcomedEpoch: number) => void | Promise<void>) | null;
  private permissionResponseTargetStore: ExecutionRunPermissionRequestStore | null = null;
  private unregisterPermissionStoreHandlers: (() => void) | null = null;
  private disposePromise: Promise<void> | null = null;

  /**
   * Stable occurrence identities projected from this bridge's canonical
   * controller map. Consumers rebuilt per request hold `.reader` so currentness
   * always resolves through that map and the controller runtime lifetime.
   */
  private readonly runOccurrenceWitnesses = createExecutionRunOccurrenceWitnessRegistry(this.controllers);

  /** The exact Run occurrence/turn witness reader for this bridge's Session. */
  readExecutionRunOccurrenceWitnessReader(): ExecutionRunOccurrenceWitnessReaderV1 {
    return this.runOccurrenceWitnesses.reader;
  }

  /** Host-private materialization proof from this bridge's canonical resume owner. */
  captureResumeMaterialization(runId: string, occurrenceId: string): ExecutionRunResumeMaterializationAuthority | null {
    return captureExecutionRunResumeMaterialization({ runId, occurrenceId, controllers: this.controllers });
  }

  /** Lend the requester already admitted to this detached Run occurrence. */
  async captureRequester(runId: string): Promise<Readonly<{
    runSignIns?: NonNullable<ReturnType<typeof readRequesterAccountActionContext>>['runSignIns'];
    isCurrent(): boolean;
  } & (
    { bootstrap: NonNullable<ExecutionRunBackendController['requesterSessionBootstrap']>; workflowRunId?: string; attribution?: never }
    | { bootstrap?: never; workflowRunId?: string; attribution: NonNullable<ExecutionRunState['requesterWorkAttributionV1']> }
  )> | null> {
    const controller = this.controllers.get(runId);
    const run = this.runs.get(runId);
    if (controller?.kind !== 'backend' || run?.sessionId !== null
      || run.originWorkflowRunId !== controller.workflowRunId) return null;
    const signal = controller.backend.getRuntimeLifetimeSignal();
    const isCurrent = () => this.controllers.get(runId) === controller && !controller.cancelled && !signal.aborted;
    if (!isCurrent()) return null;
    if (isScopedDetachedRunAuthorization(run.executionAuthorization)) {
      const attribution = run.requesterWorkAttributionV1;
      const runSignIns = readScopedRunSignIns(run.executionAuthorization);
      return attribution ? Object.freeze({ attribution, ...(runSignIns ? { runSignIns } : {}), isCurrent }) : null;
    }
    if (controller.workflowRunId) {
      const claimed = controller.claimedWorkflowRequester;
      const workflowRunId = controller.workflowRunId;
      if (claimed) {
        const runSignIns = claimed.credentials.heldWorkflowRun?.birth.signIns ?? claimed.credentials.pressedWorkflowRun?.signIns;
        return Object.freeze({ attribution: claimed.attribution, workflowRunId, ...(runSignIns ? { runSignIns } : {}), isCurrent });
      }
      const bootstrap = controller.requesterSessionBootstrap;
      const runSignIns = readRequesterAccountActionContext(run.executionAuthorization)?.runSignIns;
      return bootstrap ? Object.freeze({ bootstrap, workflowRunId,
        ...(runSignIns ? { runSignIns } : {}), isCurrent }) : null;
    }
    const preparation = controller.requesterAccountBootstrap ??= this.prepareDetachedRequesterBootstrap(run, signal, isCurrent);
    let bootstrap: Awaited<typeof preparation> | undefined;
    try {
      bootstrap = await preparation;
    } finally {
      if (!bootstrap && controller.requesterAccountBootstrap === preparation) delete controller.requesterAccountBootstrap;
    }
    const runSignIns = readRequesterAccountActionContext(run.executionAuthorization)?.runSignIns;
    return bootstrap && isCurrent() ? Object.freeze({ bootstrap, ...(runSignIns ? { runSignIns } : {}), isCurrent }) : null;
  }

  private async prepareDetachedRequesterBootstrap(run: ExecutionRunState, signal: AbortSignal, isCurrent: () => boolean) {
    const attribution = run.requesterWorkAttributionV1;
    const requester = readRequesterAccountActionContext(run.executionAuthorization);
    const binding = requester?.authorization.binding;
    if (!attribution || !requester || !binding || binding.accountId === binding.custodianAccountId
      || binding.accountId !== attribution.accountId || binding.machineId !== attribution.machineId
      || binding.installationId !== attribution.installationId
      || requester.authorization.requesterAccountProjection?.serverId !== attribution.serverId) return null;

    const { prepareRequesterSessionBootstrap } = await import('@/daemon/sessionEncryption/requesterSessionCredentials');
    if (!isCurrent()) return null;
    let custodyCurrent: Promise<boolean> | undefined;
    const verifyMachineAdmissionCurrent = async () => isCurrent() && await (custodyCurrent ??= requester.isCurrent());
    const prepared = await prepareRequesterSessionBootstrap({
      admittedAccount: requester,
      credentials: requester.credentials,
      attribution,
      machineAdmission: { actorAccountId: binding.accountId, custodianAccountId: binding.custodianAccountId },
      homeServerIdentityId: binding.serverIdentityId,
      boundary: { serverId: attribution.serverId, serverHttpBaseUrl: requester.serverHttpBaseUrl, happyHomeDir: configuration.happyHomeDir },
      ownRequestEvidence: { kind: 'admitted' },
      verifyMachineAdmissionCurrent,
      signal,
    });
    if (!prepared) return null;
    const release = () => prepared.cleanupOnFailure().catch(() => {
      logger.warnLocalFile('[EXECUTION RUN] Requester credential preparation cleanup failed', { runId: run.runId });
    });
    if (!isCurrent()) {
      await release();
      return null;
    }
    signal.addEventListener('abort', () => { void release(); }, { once: true });
    return prepared.admitted;
  }

  /** Resolve broker/Follow authority from the exact live controller owner. */
  resolveLiveBrokerAuthority(
    request: SessionExecutionRunBrokerAuthorityRequestV1,
    detachedRequesterAccountId?: string,
  ): SessionExecutionRunBrokerAuthorityResponseV1 {
    const deny = (reason: Extract<SessionExecutionRunBrokerAuthorityResponseV1, { status: 'not_current' }>['reason']) => ({
      status: 'not_current' as const,
      reason,
    });
    const run = this.runs.get(request.executionRunId);
    if (!run) return deny('not_found');
    if (detachedRequesterAccountId !== undefined
      && (run.sessionId !== null || !isExecutionRunInRequesterAccountScope(run, detachedRequesterAccountId, this.runtimeAccountId))) {
      return deny('identity_mismatch');
    }
    if (request.expectedIntent !== undefined && run.intent !== request.expectedIntent) return deny('identity_mismatch');
    if (run.status !== 'running') return deny('terminal');
    const controller = this.controllers.get(run.runId);
    if (!controller || controller.cancelled) return deny('runtime_unavailable');
    if (request.expectedProviderConnectionModel) {
      const expected = request.expectedProviderConnectionModel;
      const accepted = run.launch?.modelSelection;
      if (!accepted || run.backendId !== expected.agentId
        || accepted.agentTargetKey !== expected.agentTargetKey
        || readSessionModelRefProviderConnectionId(accepted) !== expected.providerConnectionId
        || accepted.modelId !== expected.modelId) return deny('identity_mismatch');
    }
    // The Run's own accepted provider-model selection; null when it selected
    // nothing and inherits its parent Session's. One derivation serves the
    // direct-material expectation below and the broker attestation returned.
    const ownTeamCredentialModel = run.launch?.teamCredentialModel
      ? {
        resourceId: run.launch.teamCredentialModel.resourceId,
        deliveryMode: run.launch.teamCredentialModel.deliveryMode,
      }
      : null;
    if (request.expectedDirectMaterialUse) {
      const expectedDirectMaterialUse = request.expectedDirectMaterialUse;
      if (expectedDirectMaterialUse.slot.kind === 'provider_model') {
        if (
          ownTeamCredentialModel?.resourceId !== expectedDirectMaterialUse.resourceId
          || ownTeamCredentialModel.deliveryMode !== 'direct'
        ) {
          return deny('identity_mismatch');
        }
      } else {
        if (!('disclosedMember' in expectedDirectMaterialUse)) return deny('identity_mismatch');
        // The registration once materialization returned; before that, the
        // exact selection this Run reported for the materialization now asking.
        const registration = run.launch?.connectedServicesRegistration;
        const attested = registration
          ? { bindings: registration.connectedServicesBindings, agent: registration.agentContribution ?? null }
          : run.launch?.connectedServicesSelection && run.launch.connectedServicesSelectionAgent
            ? { bindings: run.launch.connectedServicesSelection, agent: run.launch.connectedServicesSelectionAgent }
            : null;
        const serviceId = buildQualifiedPluginContributionKey(
          expectedDirectMaterialUse.disclosedMember.service,
        );
        const selection = attested?.bindings.bindingsByServiceId[serviceId];
        const purpose = expectedDirectMaterialUse.slot.purpose;
        if (
          !attested?.agent
          || attested.agent.pluginId !== purpose.consumer.pluginId
          || attested.agent.localId !== purpose.consumer.localId
          || selection?.source !== 'team_resource'
          || selection.resourceId !== expectedDirectMaterialUse.resourceId
          || selection.deliveryMode !== 'direct'
          || !selection.disclosedMember
          || !sameQualifiedConnectedAccountRef(
            selection.disclosedMember,
            expectedDirectMaterialUse.disclosedMember,
          )
        ) return deny('identity_mismatch');
      }
    }

    let occurrenceId: string;
    let runtimeState: 'active_turn' | 'idle';
    let activeTurnId: string | null;
    if (controller.kind === 'backend') {
      if (controller.backend.getRuntimeLifetimeSignal().aborted) return deny('runtime_unavailable');
      occurrenceId = controller.controllerOccurrenceId;
      try {
        const witness = controller.backend.readActiveTurnAdmissionWitness?.() ?? null;
        runtimeState = witness ? 'active_turn' : 'idle';
        activeTurnId = witness?.turnId ?? null;
      } catch {
        return deny('runtime_unavailable');
      }
    } else {
      const occurrence = this.runOccurrenceWitnesses.reader.readCurrentRunOccurrence(run.runId);
      if (!occurrence) return deny('runtime_unavailable');
      const witness = occurrence.readActiveTurnAdmissionWitness();
      occurrenceId = occurrence.occurrenceId;
      runtimeState = witness ? 'active_turn' : 'idle';
      activeTurnId = witness?.turnId ?? null;
    }
    if (request.expectedOccurrenceId !== null && occurrenceId !== request.expectedOccurrenceId) {
      return deny('occurrence_mismatch');
    }
    const requesterAccountId = request.includeRequester ? resolveExecutionRunRequesterAccountId(run) : undefined;
    return {
      status: 'current',
      executionRunId: run.runId,
      occurrenceId,
      parentSessionId: run.sessionId,
      ...(run.sessionId === null && controller.kind === 'backend' && controller.workflowRunId
        ? { workflowRunId: controller.workflowRunId } : {}),
      // An attached Run draws Team credentials through its parent Session, never its own Project source.
      ...(run.sessionId === null && run.launch?.projectSourceRef ? { projectSourceRef: run.launch.projectSourceRef } : {}),
      intent: run.intent,
      runtimeState,
      activeTurnId,
      ...(run.actionInvocation ? { actionInvocation: run.actionInvocation } : {}),
      ...(requesterAccountId ? { requesterAccountId } : {}),
      teamCredentialProviderModel: ownTeamCredentialModel,
    };
  }

  /**
   * The host-only Run scope one Session-owned Run's runtime composition consumes.
   *
   * It retains the accepted Action invocation, exposes this bridge's
   * canonical occurrence owner and re-scopes the parent Session's
   * durable transcript writer onto this Run's sidechain. Detached Runs and Runs
   * without parent Session custody receive no scope at all.
   */
  private createSessionOwnedRunScope(runId: string, completingController?: ExecutionRunBackendController): ExecutionRunHostRunScopeBinding | null {
    const host = this.sessionInteractionHost;
    const run = this.runs.get(runId);
    if (!host || !run || typeof run.sessionId !== 'string' || run.sessionId.trim().length === 0) {
      return null;
    }
    const sidechainId = run.sidechainId;
    const parentSession = host.session;
    const requesterAccountId = resolveExecutionRunRequesterAccountId(run);
    return Object.freeze({
      runId,
      workDepth: run.depth,
      ...(run.actionInvocation ? { actionInvocation: run.actionInvocation } : {}),
      ...(requesterAccountId ? { requesterAccountId } : {}),
      sidechainId,
      retainStartedSession: async (started, witness) => {
        const starter = readOwnRunSessionStarter(run, this.runtimeAccountId, witness);
        // The daemon leaves these Sessions with their manager, who gets the result instead.
        if (!starter) return false;
        const signIn = await host.readOwnerAccountCredentials?.();
        if (signIn && !canReadStartedSessions(signIn)) return false;
        const child = { ...started, ...starter };
        await retainExecutionRunStartedSession(runId, child);
        this.startedSessionReturns.add(runId, child);
        return true;
      },
      readCurrentRunOccurrence: (id: string) => (
        this.runOccurrenceWitnesses.reader.readCurrentRunOccurrence(id)
      ),
      publishSupportedSessionReadActions: (actionIds, runtimeLifetimeSignal) => {
        const controller = this.controllers.get(runId);
        if (
          !controller
          || controller.kind !== 'backend'
          || runtimeLifetimeSignal.aborted
          || controller.backend.getRuntimeLifetimeSignal() !== runtimeLifetimeSignal
        ) return;
        controller.supportedSessionReadActions = Object.freeze([...actionIds]);
      },
      retainInheritedProject: projectRef => {
        const current = this.runs.get(runId);
        // A chosen Project is already in the record, and so is one inherited by an earlier opening.
        if (!current || current.launch?.projectRef || current.launch?.projectSourceRef) return;
        this.runs.set(runId, { ...current, launch: { ...current.launch, projectRef } });
      },
      projectRunTranscriptSession: () => {
        const existing = completingController ? undefined : this.runTranscriptTargets.get(runId);
        if (existing) return existing;
        const commitMedia = parentSession.sendAgentSessionMediaCommitted?.bind(parentSession);
        const target: NativeAgentSessionRunTranscriptTarget = {
          ...(commitMedia ? {
            sendAgentSessionMediaCommitted: async (provider, request) => {
              const controller = this.controllers.get(runId);
              if (controller?.kind !== 'backend') throw createExecutionRunTranscriptCustodyError();
              await runWithExecutionRunTranscriptCustody({
                controller,
                isCurrent: () => isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers }),
                write: () => commitMedia(provider, { ...request, sidechainId, provenanceSource: 'sidechain' }),
              });
            },
          } : {}),
          sessionId: parentSession.sessionId,
          requiresDurableTurnCompletionMarker: true,
          readHostTurnCompletionPublication: (turnId) => {
            const controller = this.controllers.get(runId);
            if (controller?.kind !== 'backend' || controller.cancelled) return;
            const hostCompletion = controller.hostCompletionPublication;
            return hostCompletion?.turnId === turnId ? hostCompletion.publication : undefined;
          },
          updateMetadata: (updater) => parentSession.updateMetadata(updater),
          enqueueUserTextMessageCommitted: async (text, opts) => {
            const controller = this.controllers.get(runId);
            const enqueue = parentSession.enqueueUserTextMessageCommitted?.bind(parentSession);
            if (!controller || !enqueue) throw createExecutionRunTranscriptCustodyError();
            const write = () => enqueue(text, { ...opts, sidechainId });
            if (controller.kind === 'backend') {
              return await runWithExecutionRunTranscriptCustody({ controller, write, isCurrent: () => isExecutionRunControllerCurrent({
                runId, controller, controllers: this.controllers,
              }) });
            }
            return await write();
          },
          enqueueAgentMessageCommitted: async (provider, body, opts) => {
            // Custody is re-read per write: a superseded or settled controller
            // must refuse rather than reach the parent's main transcript.
            const controller = this.controllers.get(runId);
            if (!controller) throw createExecutionRunTranscriptCustodyError();
            if (controller.kind !== 'backend') {
              // Voice and other non-backend controllers own no pending-input
              // acceptance gate, but the sidechain is still theirs.
              return await parentSession.enqueueAgentMessageCommitted(
                provider,
                { ...body, sidechainId },
                opts,
              );
            }
            const currentRun = this.runs.get(runId);
            if (!currentRun) throw createExecutionRunTranscriptCustodyError();
            if (body.type === 'task_complete' || body.type === 'turn_failed' || body.type === 'turn_cancelled') {
              // Host structured completion must reach durable custody before the
              // native terminal fact selects the exact visible reply result.
              if (completingController !== controller) await controller.pendingHostBarrier;
            }
            const profile = resolveExecutionRunIntentProfileFromCatalog(this.readRunProfileCatalog(runId),
              currentRun.intent, currentRun.profileId, currentRun.profileSourceCustody);
            body = projectExecutionRunTranscriptBody(profile, body);
            const runtimeTurnId = typeof opts.meta?.runtimeTurnId === 'string'
              ? opts.meta.runtimeTurnId.trim()
              : '';
            const inputTurn = runtimeTurnId.length > 0
              ? [controller.currentInputTurn, controller.lastInputTurn]
                  .find((candidate) => candidate?.turnId === runtimeTurnId)
              : undefined;
            const toolNormalizationSource = controller.backend.toolNormalizationSource;
            const sourceOptions = toolNormalizationSource ? { ...opts, toolNormalizationSource } : opts;
            const runScopedOpts = inputTurn
              ? {
                  ...sourceOptions,
                  meta: {
                    ...opts.meta,
                    happierExecutionRunInputTurnV1: {
                      turnId: inputTurn.turnId,
                      inputIds: [...inputTurn.inputIds],
                      state: inputTurn.state,
                    },
                  },
                }
              : sourceOptions;
            const projected = createExecutionRunTranscriptProjection({
              controller,
              sidechainId,
              isCurrent: () => isExecutionRunControllerCurrent({
                runId,
                controller,
                controllers: this.controllers,
              }),
              session: parentSession,
            }).enqueueAgentMessageCommitted;
            if (!projected) throw createExecutionRunTranscriptCustodyError();
            const terminal = body.type === 'task_complete' || body.type === 'turn_failed' || body.type === 'turn_cancelled';
            const requiresDeliveredResult = terminal || (inputTurn !== undefined && isExecutionRunCommittedAssistantResult(body, runScopedOpts));
            const publicationOptions = requiresDeliveredResult ? { ...runScopedOpts, admission: {
              ...readExecutionRunAnswerAdmission(controller),
              ...runScopedOpts.admission,
              requireDelivery: true,
            } } : runScopedOpts;
            const replyObservation = { controller, runId, session: parentSession, sidechainId, body, options: runScopedOpts,
              isCurrent: () => isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers }),
              isReplaced: () => this.isRunControllerReplaced(runId, controller) };
            // The accepted input and its committed answer are the Home's fulfillment
            // witnesses. The terminal row carries a refusal if Home cannot settle it.
            const replyOwnedByBoundedCompletion = currentRun.runClass === 'bounded'
              && controller.pendingInputAcceptance !== undefined && completingController !== controller;
            const refusals = body.type === 'task_complete' && !replyOwnedByBoundedCompletion
              ? await observeExecutionRunCommittedReply(replyObservation) : undefined;
            const result = await projected(provider, body, refusals ? {
              ...publicationOptions, meta: { ...publicationOptions.meta, [EXECUTION_RUN_REPLY_REFUSALS_META_KEY]: refusals },
            } : publicationOptions);
            if (body.type !== 'task_complete' && isCommittedTranscriptAdmissionSatisfied(publicationOptions.admission, result)) {
              await observeExecutionRunCommittedReply({ ...replyObservation, awaitsHome: requiresDeliveredResult && !result.delivered });
            }
            return result;
          },
        };
        if (!completingController) this.runTranscriptTargets.set(runId, target);
        return Object.freeze(target);
      },
    });
  }

  private registerRunOccurrence(
    params: Parameters<RegisterExecutionRunOccurrence>[0],
    settleStart?: (runId: string) => void,
  ): () => void {
    const { runId, sidechainId, controller } = params;
    const transcript = controller.kind === 'backend' ? this.createSessionOwnedRunScope(runId)?.projectRunTranscriptSession() : undefined;
    // Voice has one controller occurrence across its chat/isolated-commit
    // runtimes. Its existing terminal fact owns this registration's lifetime;
    // the manager must also prove an actual current runtime on every read.
    let runtimeLifetimeSignal: AbortSignal;
    if (controller.kind === 'backend') {
      runtimeLifetimeSignal = controller.backend.getRuntimeLifetimeSignal();
      if (transcript && controller.streamWriter) {
        controller.streamWriter = joinStreamedAnswersToTranscript({
          writer: controller.streamWriter, session: transcript, sidechainId, streamedSoFar: async () => await controller.pendingHostBarrier,
        });
      } else if (transcript && this.runs.get(runId)?.runClass === 'bounded') {
        writeTranscriptAnswerByHost(transcript);
      }
    } else {
      const lifetime = new AbortController();
      runtimeLifetimeSignal = lifetime.signal;
      void controller.terminalPromise.then(() => lifetime.abort());
    }
    const occurrence = this.runOccurrenceWitnesses.register({ runId, sidechainId, controller,
      runtimeLifetimeSignal,
      isRuntimeLive: () => !controller.cancelled && (controller.kind === 'backend'
        || this.voiceAgentManager.readCurrentRuntimeOccurrence(controller.voiceAgentId) !== null),
      readActiveTurnAdmissionWitness: () => controller.kind === 'backend'
        ? controller.backend.readActiveTurnAdmissionWitness?.() ?? null
        : this.voiceAgentManager.readCurrentRuntimeOccurrence(controller.voiceAgentId)?.activeTurnAdmissionWitness ?? null,
      readAppliedChildSelection: () => readExecutionRunAppliedChildSelection(this.runs.get(runId)),
      readStartLimits: () => this.readStartLimits(runId),
    });
    const quietAfterMs = this.runs.get(runId)?.launch?.tellLeadWhenQuietAfterMs;
    const quiet = controller.kind === 'backend' && typeof quietAfterMs === 'number'
      ? createHelperQuietDeadline({ intervalMs: quietAfterMs, now: this.getNowMs,
        onQuiet: evidence => this.returnQuietRunUpdate(runId, evidence) })
      : undefined;
    if (quiet && controller.kind === 'backend') {
      this.quietDeadlines.set(controller, quiet);
      runtimeLifetimeSignal.addEventListener('abort', quiet.stop, { once: true });
    }
    const unsubscribeRuntimeEvents = controller.kind === 'backend'
      ? controller.backend.subscribeRuntimeEvents?.(event => {
        if (event.kind === 'turn-start' || event.kind === 'runtime-ended') settleStart?.(runId);
        if (event.kind === 'recovery-waiting' || event.kind === 'recovery-wait-ended') {
          quiet?.changeWait('recovery', event.kind === 'recovery-waiting');
        } else if (event.kind !== 'recovery-released') quiet?.observe(event);
        if (transcript && event.kind === 'transcript-message-committed' && 'sessionId' in event && event.role === 'assistant'
          && event.sidechainId === undefined && isSessionScopedRuntimeTranscriptEvent(event)) {
          void runInExecutionRunTranscriptSecretScope(this.readRunTranscriptSecrets(runId), () => projectRuntimeTranscriptEvent({
            session: transcript, provider: this.parentProvider, event: { ...event, sidechainId },
          })).catch(() => {
            logger.warnLocalFile('[EXECUTION RUN] Could not write native transcript message', { runId });
          });
        } else if (event.kind === 'runtime-ended') {
          void this.handleBackendRuntimeEnded(runId, controller, event).catch(() => {
            logger.warnLocalFile('[EXECUTION RUN] Native termination settlement failed', { runId, code: 'execution_run_settlement_failed' });
          });
        } else if (event.kind === 'recovery-waiting' || event.kind === 'recovery-wait-ended' || event.kind === 'recovery-released') {
          if (!isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers })) return;
          const run = this.runs.get(runId);
          if (!run || run.status !== 'running') return;
          if (event.kind === 'recovery-waiting') {
            const { status, resetAtMs, nextCheckAtMs, selectedAuth } = event.recovery;
            const target = selectedAuth.kind === 'group' ? { ...selectedAuth, profileId: null }
              : selectedAuth.kind === 'profile' ? selectedAuth : undefined;
            const display = { status, resetAtMs, nextCheckAtMs, reason: event.reason };
            const visible = { display, target };
            const wait = { turnId: event.turnId, ...(event.interruptedInput ? {} : { visible }) };
            controller.recoveryWait = wait;
            this.runs.set(runId, { ...run, interruptedInput: event.interruptedInput, usageLimitRecovery: event.interruptedInput ? display : undefined,
              ...(event.providerSessionId ? { resumeHandle: {
                kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(run.backendTarget), providerSessionId: event.providerSessionId,
              } } : {}),
            });
            if (event.interruptedInput) {
              const checkpoint = this.captureCheckpoint(runId);
              if (!checkpoint) return;
              // Publish only after the Run owns the input needed to recover an armed wait.
              void this.enqueueMarkerWrite(runId, () => retainExecutionRunState(checkpoint)).then(() => {
                const current = this.runs.get(runId);
                if (!isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers })
                  || controller.recoveryWait !== wait
                  || current?.interruptedInput !== event.interruptedInput) return;
                controller.recoveryWait = { ...wait, visible };
                this.emitPublicStateUpdated(runId, { alreadyRetained: true });
              }).catch(() => {
                logger.warn('[EXECUTION RUN] Run checkpoint unavailable', { runId, code: 'execution_run_state_unavailable' });
              });
              return;
            }
          } else {
            if (controller.recoveryWait?.turnId !== event.turnId) return;
            if (run.interruptedInput?.turnId === event.turnId) {
              const { interruptedInput: _released, usageLimitRecovery: _waitDisplay, ...released } = run;
              this.runs.set(runId, released);
              if (event.kind === 'recovery-released') {
                const checkpoint = this.captureCheckpoint(runId);
                if (checkpoint) event.checkpoint(this.enqueueMarkerWrite(runId, () => retainExecutionRunState(checkpoint)));
                return;
              }
            }
            if (event.kind === 'recovery-released') return;
            delete controller.recoveryWait;
          }
          this.emitPublicStateUpdated(runId);
        } else if (event.kind === 'runtime-activity-snapshot') {
          if (controller.backend.getRuntimeLifetimeSignal().aborted) return;
          this.updateNativeRuntimeActivity(runId, controller, readNativeRuntimeActivity(event) === 'active' ? 'active' : undefined);
        } else if ((event.kind === 'turn-complete' || event.kind === 'turn-failed') && event.effectiveSpeed) {
          if (!isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers })) return;
          const run = this.runs.get(runId);
          if (run?.status !== 'running' || run.effectiveSpeed === event.effectiveSpeed) return;
          this.runs.set(runId, { ...run, effectiveSpeed: event.effectiveSpeed });
          this.emitPublicStateUpdated(runId);
        } else if (event.kind === 'config-options') {
          const run = this.runs.get(runId);
          const effortOptionId = findReasoningEffortOption(event.configOptions)?.id;
          if (!run || !effortOptionId || run.effortOptionId === effortOptionId) return;
          this.runs.set(runId, { ...run, effortOptionId });
          this.emitPublicStateUpdated(runId);
        }
      }) : undefined;
    const publishDetachedReport = async (
      turn: Readonly<{ turnId: string; inputIds?: readonly string[]; rawText: string; finishedAtMs: number }>,
      failure?: Extract<ExecutionRunHostRuntimeEvent, { kind: 'turn-failed' }>,
      cancelled = false,
    ): Promise<void> => {
      if (controller.kind !== 'backend') return;
      const published = !cancelled && await publishExecutionRunTurn({
        ...turn, runId, controller, runs: this.runs, controllers: this.controllers,
        profileCatalog: controller.profileCatalog ?? this.executionRunProfileCatalog,
        parentProvider: this.parentProvider, sendAcp: this.readRunTranscriptPublisher(runId),
        ...(failure ? { diagnostic: failure.diagnostic } : {}),
        onPublicStateUpdated: id => this.emitPublicStateUpdated(id),
      });
      const current = this.runs.get(runId);
      if (published || current?.status !== 'running' || !isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers })) return;
      const report = redactTranscriptSecrets(turn.rawText.trim());
      if (report) {
        await this.readRunTranscriptPublisher(runId)(this.parentProvider, {
          type: 'message', message: report, sidechainId: current.sidechainId,
        }, {
          localId: detachedExecutionRunAnswerId(turn.inputIds?.at(-1), readExecutionRunInputOccurrenceId(controller), turn.turnId),
          meta: { runtimeTurnId: turn.turnId },
        });
      }
      if (failure) {
        const error = projectExecutionRunError(createExecutionRunDiagnosticError(
          failure.diagnostic, failure.emittedAtMs, current.backendId,
        ), { runId });
        const latest = this.runs.get(runId);
        if (latest?.status !== 'running' || !isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers })) return;
        this.runs.set(runId, { ...latest, error, summary: error.message, ...(report ? { latestToolResult: report } : {}) });
        this.emitPublicStateUpdated(runId);
      }
    };
    const run = this.runs.get(runId);
    const detachedTurns = controller.kind === 'backend' && run?.sessionId === null && run.runClass === 'long_lived'
      ? runInExecutionRunTranscriptSecretScope(this.readRunTranscriptSecrets(runId), () => observeRetainedExecutionRunTurns({
        runId, controller, autonomousOnly: true,
        onInputTurnUpdated: () => this.emitPublicStateUpdated(runId),
        onTurnComplete: turn => publishDetachedReport(turn),
        onTurnFailed: ({ failure, ...turn }) => publishDetachedReport(turn, failure),
        onTurnCancelled: (event, turn) => publishDetachedReport({
          ...turn, turnId: event.turnId, finishedAtMs: event.emittedAtMs,
        }, undefined, true),
      })) : undefined;
    return () => {
      settleStart?.(runId);
      if (quiet && controller.kind === 'backend') {
        quiet.stop();
        this.quietDeadlines.delete(controller);
        runtimeLifetimeSignal.removeEventListener('abort', quiet.stop);
      }
      detachedTurns?.dispose();
      unsubscribeRuntimeEvents?.();
      occurrence.dispose();
    };
  }

  private async handleBackendRuntimeEnded(
    runId: string,
    controller: ExecutionRunBackendController,
    event: Extract<ExecutionRunHostRuntimeEvent, { kind: 'runtime-ended' }>,
  ): Promise<void> {
    // A provider exit arrives from the process, outside the Run operation; its diagnostic can carry provider text.
    await runInExecutionRunTranscriptSecretScope(this.readRunTranscriptSecrets(runId),
      () => this.handleBackendRuntimeEndedInRunSecretScope(runId, controller, event));
  }

  private updateNativeRuntimeActivity(runId: string, controller: ExecutionRunBackendController, activity: 'active' | undefined): void {
    if (!isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers })
      || controller.nativeRuntimeActivity === activity) return;
    controller.nativeRuntimeActivity = activity;
    this.enqueueCurrentRunCheckpoint(runId);
  }

  private async handleBackendRuntimeEndedInRunSecretScope(
    runId: string,
    controller: ExecutionRunBackendController,
    event: Extract<ExecutionRunHostRuntimeEvent, { kind: 'runtime-ended' }>,
  ): Promise<void> {
    const isCurrent = () => isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers });
    if (!isCurrent() || this.runs.get(runId)?.status !== 'running') return;
    this.updateNativeRuntimeActivity(runId, controller, undefined);
    let publicationFailure: ReturnType<typeof projectExecutionRunError> | undefined;
    try { await controller.pendingHostBarrier; }
    catch (error) { publicationFailure = projectExecutionRunError(error, { runId }); }
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running' || !isCurrent()) return;
    const inputTurns = this.projectInputTurns(run, controller);
    const canReopen = !publicationFailure && hasRestingExecutionRunInputTurn(inputTurns)
      && !controller.turnInFlight && !this.readRunAttention(run, controller)
      && !this.waitsForProjectSetupAnswer(run, controller)
      && resolveExecutionRunLifecycle(run, null, 'input').projection.state === 'recoverable';
    cancelExecutionRunController(controller);
    if (canReopen) {
      this.runs.set(runId, { ...run, inputTurns });
      await settleExecutionRunController({ runId, controller, controllers: this.controllers,
        failure: createExecutionRunDiagnosticError(
          event.diagnostic ?? { code: 'agent_execution_run_ended', severity: 'error' }, event.emittedAtMs, run.backendId,
        ),
      });
      this.emitPublicStateUpdated(runId);
      if (run.sessionId !== null) await this.reconcilePendingExecutionRunTarget(runId);
      return;
    }
    const error = publicationFailure ?? projectExecutionRunError(createExecutionRunDiagnosticError(
      event.diagnostic ?? { code: 'agent_execution_run_ended', severity: 'error' }, event.emittedAtMs, run.backendId,
    ));
    if (controller.currentInputTurn) {
      controller.lastInputTurn = { ...controller.currentInputTurn, state: 'failed', error,
        ...readUnfinishedExecutionRunTurnResult(controller.buffer) };
      controller.currentInputTurn = undefined;
    }
    controller.turnInFlight = false;
    await this.endFailedRun(run, error, controller);
  }

  /** One projection supplies both prepared sizing and actual retained delivery. */
  private readRetainedRunSessionPromptContext(runId: string): SessionRunPromptContextV1 | undefined {
    const host = this.sessionInteractionHost;
    const controller = this.controllers.get(runId);
    if (!host || controller?.kind !== 'backend') return undefined;
    return buildExecutionRunSessionPromptContext({ sessionId: host.session.sessionId,
      launchOrigin: this.runs.get(runId)?.launch?.launchOrigin,
      supportedReadActions: controller.supportedSessionReadActions ?? [] });
  }

  private async commitRunCompletionMessage(params: Readonly<{
    runId: string;
    controller: ExecutionRunBackendController;
    provider: ACPProvider;
    body: ACPMessageData;
    meta: NonNullable<Parameters<ExecutionRunTranscriptPublisher>[2]>['meta'];
    finishedAtMs: number;
    localId?: string;
  }>): Promise<void> {
    const { runId, controller, provider, body, meta, finishedAtMs } = params;
    const session = this.sessionInteractionHost?.session;
    const transcript = this.createSessionOwnedRunScope(runId)?.projectRunTranscriptSession();
    if (!session || !transcript?.enqueueAgentMessageCommitted || !body.sidechainId) {
      throw createExecutionRunTranscriptCustodyError();
    }
    const options = { localId: params.localId ?? randomUUID(),
      meta: { ...meta, runtimeEventKind: 'transcript-message-committed' }, createdAt: finishedAtMs,
      provenance: { kind: 'non_dependent' as const, source: 'external' as const },
      admission: readExecutionRunAnswerAdmission(controller) };
    const committed = await transcript.enqueueAgentMessageCommitted(provider, body, options);
    if (!isCommittedTranscriptAdmissionSatisfied(options.admission, committed)) throw createExecutionRunTranscriptCustodyError();
  }

  /** An ended Run's controller leaves the map; another one there has taken the Run over. */
  private isRunControllerReplaced(runId: string, controller: ExecutionRunController | undefined): boolean {
    const current = this.controllers.get(runId);
    return current !== undefined && current !== controller;
  }

  private async commitRunCompletionMarker(runId: string, controller: ExecutionRunBackendController, turnId: string, finishedAtMs: number): Promise<void> {
    const transcript = this.createSessionOwnedRunScope(runId, controller)?.projectRunTranscriptSession();
    const terminal = await transcript?.enqueueAgentMessageCommitted(this.parentProvider, { type: 'task_complete', id: turnId }, {
      localId: `${turnId}:task_complete`, createdAt: finishedAtMs,
      meta: { source: 'runtime', runtimeEventKind: 'turn-complete', runtimeTurnId: turnId },
      provenance: { kind: 'non_dependent', source: 'external' },
    });
    if (!terminal || !isCommittedTranscriptAdmissionSatisfied(readExecutionRunAnswerAdmission(controller), terminal)) {
      throw createExecutionRunTranscriptCustodyError();
    }
  }

  private createRunFailureProjector(runId: string, session: Parameters<typeof createRuntimeFailureTranscriptProjector>[0]['session']) {
    const agentId = this.runs.get(runId)?.backendId;
    return createRuntimeFailureTranscriptProjector({ session, provider: this.parentProvider,
      providerName: agentId ? resolveAgentDisplayTitle(agentId) ?? '' : '' });
  }

  /** A refusal that leaves the conversation open is explained in its transcript. */
  private async commitRunInputRefusal(runId: string, controller: ExecutionRunBackendController,
    outcome: Parameters<NonNullable<Parameters<typeof createExecutionRunPendingInputConsumer>[0]['onInputRefused']>>[0]): Promise<void> {
    if (outcome.reason !== 'provider_rejected_before_acceptance') return;
    const run = this.runs.get(runId);
    const parent = this.sessionInteractionHost?.session;
    if (!run?.sessionId || !parent) return;
    if (!controller.currentInputTurn && !hasRestingExecutionRunInputTurn(this.projectInputTurns(run, controller))) return;
    await this.createRunFailureProjector(runId, {
      sessionId: parent.sessionId,
      // The host's refusal explains an input the Agent never accepted.
      enqueueAgentMessageCommitted: (provider, body, options) => runWithExecutionRunTranscriptCustody({
        controller,
        isCurrent: () => isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers }),
        requiresAcceptedInput: false,
        write: () => parent.enqueueAgentMessageCommitted(provider, { ...body, sidechainId: run.sidechainId }, options),
      }),
    })({ kind: 'input-rejected', sessionId: parent.sessionId,
      emittedAtMs: this.getNowMs(), inputIds: [outcome.localId], diagnostic: outcome.diagnostic, retryable: false });
  }

  /** A failed turn says why in the Run's own conversation, unless its profile already did, and settles whoever waits. */
  private async commitRunFailure(runId: string, controller: ExecutionRunBackendController,
    failure: Extract<ExecutionRunHostRuntimeEvent, { kind: 'turn-failed' }>, rawText: string, reasonPublished: boolean): Promise<void> {
    const session = this.createSessionOwnedRunScope(runId, controller)?.projectRunTranscriptSession();
    if (!session) throw createExecutionRunTranscriptCustodyError();
    if (reasonPublished) {
      await commitRuntimeTurnFailureMarker({ session, provider: this.parentProvider, event: failure });
      return;
    }
    const issue = controller.lastInputTurn?.turnId === failure.turnId
      ? controller.lastInputTurn.error?.runtimeIssueV1 : undefined;
    const project = this.createRunFailureProjector(runId, session);
    if (!('sequence' in failure)) throw createExecutionRunTranscriptCustodyError();
    const event = { ...failure, sessionId: session.sessionId };
    // Some Agents end their answer with the reason itself, such as a usage limit. The writer doesn't repeat it.
    const reason = failure.diagnostic.message?.trim();
    if (reason && rawText.trim().endsWith(reason)) {
      await project({ kind: 'transcript-message-committed', sessionId: event.sessionId, sequence: event.sequence,
        emittedAtMs: event.emittedAtMs, turnId: event.turnId, messageId: event.turnId, role: 'assistant', text: reason });
    }
    await project(event, issue ? { issue } : undefined);
  }

  private bindRunStructuredInputContext(
    host: NativeAgentSessionInteractionHostBinding,
    signal: AbortSignal,
    requesterAccountId: string | undefined,
    authorization: ExecutionRunState['executionAuthorization'],
  ): NonNullable<Parameters<typeof createRetainedExecutionRunInputDelivery>[0]['structuredInputContext']> {
    const referenceReads = host.bindRunReferenceReads?.({ requesterAccountId, authorization });
    return {
      catalogs: {
        ...(referenceReads ?? (host.readReferenceAction ? { readReferenceAction: host.readReferenceAction } : {})),
        ...(typeof host.listSkills === 'function' ? { listSkills: host.listSkills } : {}),
        ...(typeof host.listVendorPlugins === 'function'
          ? { listVendorPlugins: host.listVendorPlugins }
          : {}),
      },
      ...(typeof host.resolveComposerReference === 'function'
        ? {
            composerReferences: {
              resolve: host.resolveComposerReference,
              signal,
            },
          }
        : {}),
      ...(typeof host.resolveComposerAttachmentForDispatch === 'function'
        ? {
            composerAttachments: {
              scope: { kind: 'session' as const, sessionId: host.session.sessionId },
              resolve: bindSessionComposerAttachmentDispatchResolver(
                host.resolveComposerAttachmentForDispatch, host.session.sessionId,
              ),
              signal,
            },
          }
        : {}),
    };
  }

  /**
   * Compose one exact-target pending consumer for a retained Session-owned Run.
   * The parent Session client owns custody, claim ordering and settlement.
   */
  private attachRetainedRunSessionInput(params: Readonly<{
    /** The one-shot Run began in this process, so every message it took is known here. */
    startedHere?: boolean;
    runId: string;
    sidechainId: string;
    controller: ExecutionRunBackendController;
    firstInput?: Parameters<AttachRetainedRunSessionInput>[0]['firstInput'];
    /** The message this Run was already opened again for. Refused once more, it ends the Run. */
    reopenedForInput?: string;
  }>): RetainedRunSessionInputAttachment | null {
    const { controller, firstInput, runId, sidechainId } = params;
    const bounded = controller.boundedInput;
    // Explicit bounded recovery already owns this exact target's Pending binding.
    // The ordinary consumer follows once that input is accepted.
    if (this.boundedRecoveryInputs.has(runId)) return null;
    const host = this.sessionInteractionHost;
    const bindPendingInput = host?.session.bindExecutionRunPendingInput;
    if (!host || typeof bindPendingInput !== 'function') return null;
    const profileCatalog = controller.profileCatalog ?? this.executionRunProfileCatalog;
    // A one-shot Run stops taking messages as soon as its loop has decided to end.
    const isCurrent = (): boolean => (!bounded || controller.boundedInput === bounded) && isExecutionRunControllerCurrent({
      runId,
      controller,
      controllers: this.controllers,
    });
    const publishAutonomousReport = async (turn: Readonly<{ turnId: string; rawText: string; finishedAtMs: number }>,
      reason: 'turn-end' | 'abort'): Promise<void> => {
      const admission = readExecutionRunAnswerAdmission(controller);
      const flushed = await controller.streamWriter?.flushAll({ reason, admission,
        ...(reason === 'abort' ? { interruptedReason: 'turn-cancelled' } : {}) });
      if (flushed?.segments.some(segment => segment.sidechainId === sidechainId
        && segment.kind === 'assistant' && segment.sawText && segment.didDurablyFlush)) return;
      const run = this.runs.get(runId);
      const text = turn.rawText.trim();
      if (!text || !run || !isCurrent()
        || resolveExecutionRunIntentProfileFromCatalog(profileCatalog, run.intent, run.profileId, run.profileSourceCustody)
          .transcriptMaterialization !== 'full') return;
      await this.commitRunCompletionMessage({ runId, controller, provider: this.parentProvider,
        body: { type: 'message', message: text, sidechainId }, meta: { runtimeTurnId: turn.turnId }, finishedAtMs: turn.finishedAtMs });
    };
    const publishTurn = async (turn: Readonly<{ turnId: string; inputIds?: readonly string[]; rawText: string; finishedAtMs: number;
      resultContract?: ExecutionRunBackendController['turnResultContract'];
      failure?: Extract<ExecutionRunHostRuntimeEvent, { kind: 'turn-failed' }> }>): Promise<void> => {
      const { failure, ...finishedTurn } = turn;
      const published = await publishExecutionRunTurn({
        ...finishedTurn, ...(failure ? { diagnostic: failure.diagnostic } : {}), runId, controller, runs: this.runs, controllers: this.controllers,
        profileCatalog, parentProvider: this.parentProvider,
        sendAcp: async (provider, body, options) => {
          // This callback receives canonical profile completions, not arbitrary
          // native metadata. Baseline/admission notices are not turn results.
          if (body.type !== 'message' || options?.meta?.runtimeTurnId !== turn.turnId) {
            await this.sendAcp(provider, body, options);
            return;
          }
          await this.commitRunCompletionMessage({ runId, controller, provider, body, meta: options.meta,
            finishedAtMs: turn.finishedAtMs });
        },
        reviewComments: this.reviewComments,
        onPublicStateUpdated: (id) => this.emitPublicStateUpdated(id),
        admitNextInput: async ({ instructions, localId }) => {
          if (!isCurrent() || controller.cancelled) return { status: 'rejected', code: 'execution_run_not_allowed' };
          const admit = host.session.enqueueSessionUserMessageWithDisposition;
          if (!admit) return { status: 'rejected', code: 'execution_run_not_allowed', message: 'Canonical retained continuation admission is unavailable' };
          const result = await admit.call(host.session, { text: instructions, localId,
            inputAdmission: this.buildRunInputAdmission(runId),
            recipient: { kind: 'execution_run', runId }, requestedAction: { v: 1, kind: 'enqueue' } });
          return result.status === 'rejected' || result.status === 'outcomeUnknown'
            ? { status: result.status, code: result.code } : { status: 'accepted' };
        },
      });
      if (!isCurrent()) return;
      if (!turn.inputIds?.length) {
        if (!published) await publishAutonomousReport(turn, 'turn-end');
        return;
      }
      if (failure) {
        await controller.streamWriter?.flushAll({ reason: 'turn-end', admission: readExecutionRunAnswerAdmission(controller) });
        await this.commitRunFailure(runId, controller, failure, turn.rawText, published);
        return;
      }
      const completedInput = controller.lastInputTurn;
      if (completedInput?.turnId !== turn.turnId) return;
      if (completedInput.state !== 'completed' && completedInput.state !== 'failed') return;
      const admission = readExecutionRunAnswerAdmission(controller);
      const flushed = await controller.streamWriter?.flushAll({ reason: 'turn-end', admission });
      if (!isCurrent()) return;
      if (completedInput.state === 'failed') {
        const session = this.createSessionOwnedRunScope(runId, controller)?.projectRunTranscriptSession();
        if (!session) throw createExecutionRunTranscriptCustodyError();
        await commitRuntimeTurnFailureMarker({ session, provider: this.parentProvider,
          event: { turnId: turn.turnId, emittedAtMs: turn.finishedAtMs }, admission });
        return;
      }
      const currentInput = controller.lastInputTurn;
      if (currentInput?.turnId !== turn.turnId) return;
      const answer = flushed?.segments.findLast(segment => segment.kind === 'assistant'
        && segment.sidechainId === sidechainId && segment.sawText
        && segment.meta?.runtimeTurnId === turn.turnId);
      if (answer && !currentInput.committedResultLocalId) {
        if (!isCommittedTranscriptAdmissionSatisfied(admission, { persisted: answer.didDurablyFlush, delivered: answer.didDeliver })) {
          throw createExecutionRunTranscriptCustodyError();
        }
        controller.lastInputTurn = { ...currentInput, committedResultLocalId: answer.localId,
          ...(answer.didDeliver ? {} : { resultAwaitsHome: true }) };
      }
      // Streaming only decides whether an answer also shows while it is written. Without it, the answer is written here.
      const text = turn.rawText.trim();
      const run = this.runs.get(runId);
      if (!published && !controller.streamWriter && !currentInput.committedResultLocalId && text && run
        && resolveExecutionRunIntentProfileFromCatalog(profileCatalog, run.intent, run.profileId, run.profileSourceCustody)
          .transcriptMaterialization === 'full') {
        await this.commitRunCompletionMessage({ runId, controller, provider: this.parentProvider,
          body: { type: 'message', message: text, sidechainId }, meta: { runtimeTurnId: turn.turnId }, finishedAtMs: turn.finishedAtMs });
      }
      await this.commitRunCompletionMarker(runId, controller, turn.turnId, turn.finishedAtMs);
    };
    const referencingRun = this.runs.get(runId);
    const runInput = createRetainedExecutionRunInputDelivery({
      runId,
      readWorkflowReturn: input => {
        const authority = readSessionInputAuthority(input.meta, 'stored');
        return this.readAdmittedWorkflowReturn(runId, input, authority?.v === 1 ? authority.returnedAnswer : undefined);
      },
      runs: this.runs,
      agentId: this.runs.get(runId)?.backendId,
      controller,
      reopenedForInput: params.reopenedForInput,
      onInputTurnUpdated: () => {
        this.emitPublicStateUpdated(params.runId);
        // What waited for this turn can go now. A one-shot Run looks itself before it ends.
        if (!bounded && !controller.turnInFlight) consumer.wake();
      },
      ...(bounded ? { prepareNextBoundedTurn: bounded.prepareNextTurn } : {
        onTurnComplete: publishTurn, onTurnFailed: publishTurn,
        // Somebody stopped this turn and the Run goes on. The marker settles whoever waits for its answer.
        onTurnCancelled: async (event, turn) => {
          if (!isCurrent()) return;
          if (!turn.inputIds?.length) {
            await publishAutonomousReport({ turnId: event.turnId, rawText: turn.rawText, finishedAtMs: event.emittedAtMs }, 'abort');
            return;
          }
          await controller.streamWriter?.flushAll({ reason: 'abort', interruptedReason: 'turn-cancelled' });
          const transcript = this.createSessionOwnedRunScope(runId, controller)?.projectRunTranscriptSession();
          if (!transcript) throw createExecutionRunTranscriptCustodyError();
          await commitRuntimeTurnCancellationMarker({ session: transcript, provider: this.parentProvider, event });
        },
      }),
      preparePersonInputReports: async (localId, receipt) => {
        const run = this.runs.get(runId);
        return run && isVerifiedRunPersonInput(receipt)
          ? this.preparePersonInputReports(run, controller, localId) : undefined;
      },
      beforeNativeInputDispatch: (localId, steer, afterAcceptance) => {
        host.session.markPendingProviderInputDispatched?.([localId]);
        const incumbentAcceptance = controller.pendingInputAcceptance ?? 'accepted';
        const anchor = consumer.awaitAcceptedUserAnchor(localId);
        if (afterAcceptance) void anchor.then(result => { if (result === 'accepted') afterAcceptance(); });
        // A refusal restores the preceding anchor. An unconfirmed steer belongs
        // to an already working turn, whose own anchor still governs its output.
        controller.pendingInputAcceptance = anchor.then(result =>
          result === 'not_accepted' || (steer && result === 'unknown') ? incumbentAcceptance : result);
      },
      beforeProviderInput: async (localId) => {
        // Settle prior output before a new turn can reset its buffer or capture an obsolete saved revision.
        await controller.pendingHostBarrier;
        const start = this.runs.get(runId);
        if (!start || !isCurrent()) throw createExecutionRunTranscriptCustodyError();
        const profile = resolveExecutionRunIntentProfileFromCatalog(profileCatalog,
          start.intent, start.profileId, start.profileSourceCustody);
        await profile.onBeforeRetainedInput?.({ start, localId });
      },
      readInitialProfileContext: () => {
        const start = this.runs.get(runId);
        if (!start) return '';
        const profile = resolveExecutionRunIntentProfileFromCatalog(profileCatalog,
          start.intent, start.profileId, start.profileSourceCustody);
        return profile.buildInitialInputContext?.({ start, structuredMeta: start.structuredMeta }) ?? '';
      },
      ...(firstInput ? { firstInput: { ...firstInput, render: (text) => {
        const start = this.runs.get(runId);
        // The Agent intent's task has its own input beside the words. A conversation starts with the words themselves.
        const task = start?.intent === 'agent'
          ? resolveExecutionRunIntentProfileFromCatalog(profileCatalog, start.intent, start.profileId, start.profileSourceCustody)
            .buildPrompt({ ...buildExecutionRunProfileStartParams(start), instructions: text })
          : text;
        return [task, buildExecutionRunResultContractPrompt(firstInput.resultContract)].filter(Boolean).join('\n\n');
      } } } : {}),
      sessionRunContext: this.readRetainedRunSessionPromptContext(runId),
      authorizeProviderEffect: () => this.authorizeRunProviderEffect(runId, { retainedSessionInput: !bounded }),
      readAccessWithdrawal: () => this.readRunAccessWithdrawal(runId),
      structuredInputContext: this.bindRunStructuredInputContext(
        host, controller.backend.getRuntimeLifetimeSignal(),
        referencingRun && resolveExecutionRunRequesterAccountId(referencingRun),
        referencingRun?.executionAuthorization,
      ),
    });
    const reopening = this.reopeningPendingInput.get(runId);
    const isReport = (input: ExecutionRunAdmittedPendingInputV1): boolean =>
      input.inputAdmissionReceipt?.issuer === 'authenticatedMachine'
      && input.inputAdmissionReceipt.startedWorkReturn !== undefined;
    const consumer = createExecutionRunPendingInputConsumer({
      recipient: { kind: 'execution_run', runId },
      sidechainId,
      bindPendingInput: (binding) => bindPendingInput.call(host.session, binding),
      ...(!bounded && reopening && reopening.localId === params.reopenedForInput ? {
        reopeningInput: {
          localId: reopening.localId,
          isPending: () => this.reopeningPendingInput.get(runId) === reopening,
          settle: () => this.settleReopeningInput(runId, reopening),
        },
      } : {}),
      ...(!bounded ? {
        onUnsettledInputDrained: () => this.notifyReplacementInputDrained(runId),
        readTogetherOpeningInputId: () => controller.turnInFlight && !controller.delegatedTurn
          && this.runs.get(runId)?.runtimeSettings?.accountSettings?.sessionPendingQueueDrainMode === 'drain_all'
          ? controller.currentInputTurn?.inputIds[0] : undefined,
      } : {}),
      homeRefused: this.homeRefused.signal,
      getMetadataSnapshot: () => host.session.getMetadataSnapshot(),
      readPermissionCeiling: (request, receipt, localId) => this.readRunStarterPermissionCeiling(runId, request, receipt, localId),
      // A one-shot Run already holds the runner through its turn and drains input before it settles.
      allowInputDuringRunnerReplacement: bounded !== undefined,
      readRuntimeActivity: () => ({
        turnInFlight: controller.turnInFlight || (!bounded && this.restoredRunWaits.has(runId)),
        supportsSteer: !this.restoredRunWaits.has(runId) && !controller.delegatedTurn
          && controller.backend.interaction?.capabilities.delivery.includes('steer') === true,
      }),
      isCurrent,
      ...(bounded ? { holdInput: async (input: ExecutionRunAdmittedPendingInputV1) => {
        const run = this.runs.get(runId);
        return isReport(input) && run !== undefined && await this.readRunWorkerReportHold(run, { claimedReport: true }) === true;
      } } : {}),
      refuseInput: input => !bounded && isReport(input) && this.readCurrentRunWorkerReportHold(runId) === true
        ? 'provider_unavailable_before_acceptance' : this.refuseInputOutsideTokenLimits(runId, input),
      onInputRefused: (outcome) => {
        this.endWaitsForRefusedInput(runId, outcome.localId, outcome.diagnostic.code);
        void this.commitRunInputRefusal(runId, controller, outcome).catch(() => {
          logger.warn('[EXECUTION RUN] The reason of a refused message could not be written', { runId });
        });
      },
      reopenForInput: async ({ localId, diagnostic, reason }, release) => !bounded
        && ((reason === 'provider_unavailable_before_acceptance' && diagnostic.code === EXECUTION_RUN_ACCOUNTS_CHANGED)
          || (params.reopenedForInput !== localId && diagnostic.code === 'provider_endpoint_unauthorized'
            && (reason === 'provider_unavailable_before_acceptance' || reason === 'provider_rejected_before_acceptance')))
        && await this.reopenRunWithCurrentAccounts(runId, controller, localId, release),
      onInputRejectedBeforeEffect: async (outcome) => {
        // The one-shot loop settles its own turns.
        if (bounded) return;
        const error = projectExecutionRunError(createExecutionRunDiagnosticError(
          outcome.diagnostic, this.getNowMs(), this.runs.get(runId)?.backendId,
        ), { runId });
        await this.settleRetainedRunInputRefusal(runId, controller, error);
      },
      delivery: runInput.delivery,
    });
    if (!bounded) {
      controller.hasUnsettledSessionInput = consumer.hasUnsettledInput;
      controller.wakePendingSessionInput = consumer.wake;
      if (reopening && reopening.localId === params.reopenedForInput) reopening.attached = true;
    }
    return Object.freeze({
      awaitInputAdmission: (localId: string) => consumer.awaitAcceptedUserAnchor(localId),
      ...(bounded ? {
        drain: async () => await consumer.drain().catch(() => {
          logger.warn('[EXECUTION RUN] Waiting messages could not be read', { runId });
        }),
        endHomeAdmissionWait: consumer.endHomeAdmissionWait,
      } : {}),
      release: async () => {
        runInput.dispose();
        await consumer.dispose();
        // Nobody reads what still waits for a finished one-shot Run, so its sender is told: now, or once the Home is back.
        if (bounded) this.returnWaitingRunInputs(runId, params.startedHere);
      },
    });
  }

  private returnWaitingRunInputs(runId: string, returnLostClaims?: ReturnLostClaims): void {
    void this.reconcilePendingExecutionRunTarget(runId, { returnLostClaims }).catch(() => {
      logger.warn('[EXECUTION RUN] Waiting messages of a finished Run could not be returned', { runId });
    });
  }

  private async settleRetainedRunInputRefusal(
    runId: string,
    controller: ExecutionRunBackendController,
    refusal: ReturnType<typeof projectExecutionRunError>,
    direct?: Readonly<{ priorStatus: ExecutionRunState['status']; retryable: boolean }>,
  ): Promise<void> {
    // A refused intervention cannot settle another input's accepted turn.
    if (controller.turnInFlight) return;
    // Settle prior output before deciding whether the conversation is resting.
    let publicationError: ReturnType<typeof projectExecutionRunError> | undefined;
    try {
      await controller.pendingHostBarrier;
    } catch (cause) {
      publicationError = isExecutionRunTranscriptCustodyError(cause)
        ? projectExecutionRunError(createExecutionRunTranscriptCustodyError(), { runId })
        : projectExecutionRunError(cause, { runId });
    }
    const run = this.runs.get(runId);
    if (!run || !isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers }) || controller.turnInFlight
      || resolveExecutionRunLifecycle(run, controller, 'input').projection.state !== 'current') return;
    if (!publicationError) {
      if (hasRestingExecutionRunInputTurn(this.projectInputTurns(run, controller))) return;
      // Direct input can leave an open conversation alone, or retry a refusal while resuming.
      if (direct && (direct.priorStatus === 'running' || direct.retryable)) return;
    }
    await this.endFailedRun(run, publicationError ?? refusal, controller);
  }

  /** The Run fails with this error, and its Agent ends with it. */
  private async endFailedRun(
    run: ExecutionRunState,
    error: ReturnType<typeof projectExecutionRunError>,
    controller?: ExecutionRunBackendController,
  ): Promise<void> {
    const { runId } = run;
    if (controller) cancelExecutionRunController(controller);
    const finishedAtMs = this.getNowMs();
    try {
      await this.finishRun(runId, { status: 'failed', summary: error.message, finishedAtMs, error }, {
        output: { status: 'failed', summary: error.message, runId, callId: run.callId, sidechainId: run.sidechainId,
          backendTarget: run.backendTarget, intent: run.intent, startedAtMs: run.startedAtMs, finishedAtMs, error },
        isError: true,
      });
    } finally {
      if (controller) await settleExecutionRunController({ runId, controller, controllers: this.controllers });
      this.emitPublicStateUpdated(runId);
    }
  }

  /**
   * The accounts of a waiting Run changed, for example because its pool went on to the next one. The Run opens the same
   * conversation again with what it would get now, as "Resume conversation" does, and its waiting messages follow.
   */
  private async reopenRunWithCurrentAccounts(
    runId: string, controller: ExecutionRunBackendController, localId: string, releaseInput: () => void,
  ): Promise<boolean> {
    if (this.reopeningPendingInput.has(runId)) return false;
    // Keep ownership from the refusal through the ended turn's publication and the successor's claim.
    const reopening = { localId, attached: false };
    this.reopeningPendingInput.set(runId, reopening);
    let reopenedWithInput = false;
    try {
      // What an ended turn could not store ends the Run with that reason instead.
      if (!await Promise.resolve(controller.pendingHostBarrier).then(() => true, () => false)) return false;
      const run = this.runs.get(runId);
      if (!run || controller.turnInFlight || !isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers })
        || resolveExecutionRunLifecycle(run, null, 'input').projection.state !== 'recoverable') return false;
      const admittedRun = { ...run, inputTurns: this.projectInputTurns(run, controller) };
      this.runs.set(runId, admittedRun);
      releaseInput();
      cancelExecutionRunController(controller);
      await settleExecutionRunController({ runId, controller, controllers: this.controllers });
      const open = (admittedRun: ExecutionRunState) => this.ensure(runId, {
        resume: 'if_running', admittedRun, reopenedForInput: localId, pendingReturn: 'caller',
      });
      let reopened = await open(admittedRun);
      if (!reopened.ok && reopened.errorCode === EXECUTION_RUN_ACCOUNTS_CHANGED) {
        const retained = this.runs.get(runId);
        if (this.reopeningPendingInput.get(runId) === reopening && retained?.status === 'running'
          && !this.controllers.has(runId)) {
          reopened = await open(retained);
        }
      }
      if (reopened.ok) {
        reopenedWithInput = reopening.attached;
      } else if (this.reopeningPendingInput.get(runId) === reopening && this.runs.get(runId)?.status === 'failed') {
        // The resume owner settled this opening. Its reason also belongs on the released messages.
        this.returnWaitingRunInputs(runId, true);
      }
      return true;
    } finally {
      if (!reopenedWithInput) this.settleReopeningInput(runId, reopening);
    }
  }

  private settleReopeningInput(runId: string, reopening: { localId: string; attached: boolean }): void {
    if (this.reopeningPendingInput.get(runId) !== reopening) return;
    this.reopeningPendingInput.delete(runId);
    this.notifyReplacementInputDrained(runId);
  }

  private hasUnsettledRunInput(runId: string): boolean {
    const controller = this.controllers.get(runId);
    return this.reopeningPendingInput.has(runId)
      || (controller?.kind === 'backend' && controller.hasUnsettledSessionInput?.() === true);
  }

  async hasWaitingRunInput(runId: string, signal: AbortSignal): Promise<boolean> {
    const run = this.runs.get(runId);
    const controller = this.controllers.get(runId);
    if (this.hasUnsettledRunInput(runId) || (controller?.kind === 'backend' && controller.directTurnAdmission)) return true;
    const session = this.sessionInteractionHost?.session;
    if (!session || run?.sessionId !== session.sessionId) return false;
    const pending = await session.listExecutionRunPendingDeliveryStatuses?.(runId);
    signal.throwIfAborted();
    return pending?.some(entry => entry.status === 'queued' || entry.status === 'delivering') ?? false;
  }

  private notifyReplacementInputDrained(runId: string): void {
    for (const waiter of this.runStateChangeWaiters) waiter(runId);
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running' || this.hasUnsettledRunInput(runId)
      || this.projectPublicState(run).turnInFlight !== false) return;
    // The daemon already watches this marker for the next activity transition.
    void this.writeActivityMarker(runId, this.getNowMs(), { force: true }).catch(() => {
      logger.debug('[EXECUTION RUN] Could not publish input settlement activity', { runId });
    });
  }

  /** Connects a one-shot Run that takes further messages to its Session's queue for as long as it works. */
  private attachBoundedRunSessionInput(runId: string, controller: ExecutionRunBackendController, startedHere: boolean): void {
    const run = this.runs.get(runId);
    if (!run || run.sessionId === null || !controller.backend.interaction) return;
    const attachment = this.attachRetainedRunSessionInput({ runId, sidechainId: run.sidechainId, controller, startedHere });
    if (!attachment || !controller.boundedInput) return;
    controller.boundedInput.attachment = attachment;
    const releaseOccurrence = controller.releaseSessionInputAttachment;
    controller.releaseSessionInputAttachment = async () => {
      await releaseOccurrence?.();
      await attachment.release();
    };
  }

  private enqueueCurrentRunCheckpoint(runId: string): void {
    const state = this.captureCheckpoint(runId);
    const waiting = this.waitingCheckpoints.get(runId);
    if (state && waiting) waiting.state = state;
    else if (state) {
      const checkpoint = { state };
      void this.enqueueMarkerWrite(runId, () => {
        if (this.waitingCheckpoints.get(runId) === checkpoint) this.waitingCheckpoints.delete(runId);
        return retainExecutionRunState(checkpoint.state);
      }).catch(() => {
        logger.warn('[EXECUTION RUN] Run checkpoint unavailable', { runId, code: 'execution_run_state_unavailable' });
      });
      this.waitingCheckpoints.set(runId, checkpoint);
    }
  }

  private emitPublicStateUpdated(runId: string, options?: ExecutionRunPublicStateUpdateOptions): void {
    const controller = this.controllers.get(runId);
    const transcriptSettled = options && 'transcriptSettled' in options ? options.transcriptSettled : null;
    if (transcriptSettled && controller !== transcriptSettled) return;
    // A Run that a still working turn starts after the refusal.
    if (this.homeRefused.signal.aborted && controller?.kind === 'backend') endExecutionRunHomeDeliveryWait(controller);
    const alreadyRetained = options && 'alreadyRetained' in options;
    // A checkpoint taken during transcript delivery can still count that work after it settles.
    const checkpointBecameIdle = transcriptSettled && this.checkpointedHostWork.delete(transcriptSettled)
      && readBackendExecutionRunTurnInFlight(transcriptSettled) === false;
    if (!alreadyRetained && (!transcriptSettled || checkpointBecameIdle)) this.enqueueCurrentRunCheckpoint(runId);
    for (const waiter of this.runStateChangeWaiters) waiter(runId);
    // A detached Review's position is never retained, so no saved change tells its readers.
    const detached = alreadyRetained && controller?.kind === 'backend' && controller.reviewProgress ? this.runs.get(runId) : undefined;
    if (detached?.sessionId === null) notifyDetachedExecutionRunChanged(detached);
    const callback = this.onPublicStateUpdated;
    if (!callback) return;
    // Session-state projection is not a detached-run registry. Detached runs
    // remain at this bridge/marker owner and must not acquire Session list
    // membership merely because this bridge also serves Session runs.
    if (this.runs.get(runId)?.sessionId === null) return;
    // A transcript barrier can expose a readiness transition without changing retained content.
    if (transcriptSettled && this.publishedBackendReadiness.has(transcriptSettled)
      && this.publishedBackendReadiness.get(transcriptSettled) === readBackendExecutionRunTurnInFlight(transcriptSettled)) return;
    const run = (() => {
      try {
        return this.getPublic(runId);
      } catch {
        return null;
      }
    })();
    if (!run) return;
    try {
      callback(run);
      if (controller?.kind === 'backend') this.publishedBackendReadiness.set(controller, run.turnInFlight);
    } catch {
      // Best effort
    }
  }

  async waitForRunStateChange(runId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      let finished = false;
      const finish = (error?: unknown) => {
        if (finished) return;
        finished = true;
        this.runStateChangeWaiters.delete(onChange);
        signal?.removeEventListener('abort', onAbort);
        error === undefined ? resolve() : reject(error);
      };
      const onChange = (updatedRunId: string) => {
        if (updatedRunId === runId) finish();
      };
      const onAbort = () => finish(signal?.reason ?? new Error('Execution-run observation aborted'));
      this.runStateChangeWaiters.add(onChange);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  /** Checkpoints that are last in their Run's line of writes: a newer one takes their place instead of adding a write. */
  private readonly waitingCheckpoints = new Map<string, { state: ExecutionRunState }>();

  private enqueueMarkerWrite(runId: string, write: () => Promise<void>): Promise<void> {
    this.waitingCheckpoints.delete(runId);
    return enqueueExecutionRunMarkerWrite({ markerWriteChains: this.markerWriteChains, runId, write });
  }

  private async writeActivityMarker(
    runId: string,
    nowMs: number,
    opts?: ExecutionRunActivityMarkerOptions,
    answerBarrier?: Promise<void>,
  ): Promise<void> {
    let state = opts?.force === true ? this.captureCheckpoint(runId) : null;
    const controller = answerBarrier ? this.controllers.get(runId) : undefined;
    if (state && controller?.kind === 'backend' && controller.pendingHostBarrier === answerBarrier) {
      // The checkpoint must describe readiness after this answer releases its own host barrier.
      state = { ...state, turnInFlight: readBackendExecutionRunTurnInFlight({ ...controller, hostWorkPending: false }) };
    }
    await writeExecutionRunActivityMarker({
      runId,
      nowMs,
      opts,
      runs: this.runs,
      ...(state ? { retainedState: state } : {}),
      controllers: this.controllers,
      enqueueMarkerWrite: this.enqueueMarkerWrite.bind(this),
    });
  }

  private async handleVoiceAgentIdleReaped(voiceAgentId: string): Promise<void> {
    const owned = [...this.controllers.entries()].find(([, controller]) => (
      controller.kind === 'voice_agent' && controller.voiceAgentId === voiceAgentId
    )) ?? null;
    if (!owned) return;

    const [runId, controller] = owned;
    const run = this.runs.get(runId) ?? null;
    if (!run || run.status !== 'running' || controller.cancelled) return;

    cancelExecutionRunController(controller);
    const finishedAtMs = this.getNowMs();
    const ended = projectIdleEndedExecutionRun(finishedAtMs);
    const output = {
      status: ended.status,
      summary: ended.summary,
      runId: run.runId,
      callId: run.callId,
      sidechainId: run.sidechainId,
      backendTarget: run.backendTarget,
      intent: run.intent,
      startedAtMs: run.startedAtMs,
      finishedAtMs,
    };

    try {
      await this.finishRun(
        runId,
        ended,
        { output },
      );
    } finally {
      await settleExecutionRunController({
        runId,
        controller,
        controllers: this.controllers,
      });
      this.emitPublicStateUpdated(runId);
    }
  }

  private async handleVoiceAgentTerminalFailure(voiceAgentId: string): Promise<void> {
    const owned = [...this.controllers.entries()].find(([, controller]) => (
      controller.kind === 'voice_agent' && controller.voiceAgentId === voiceAgentId
    )) ?? null;
    if (!owned) return;

    const [runId, controller] = owned;
    const run = this.runs.get(runId) ?? null;
    if (!run || run.status !== 'running' || controller.cancelled) return;

    cancelExecutionRunController(controller);
    const finishedAtMs = this.getNowMs();
    const summary = 'Voice agent runtime failed';
    const output = {
      status: 'failed',
      summary,
      runId: run.runId,
      callId: run.callId,
      sidechainId: run.sidechainId,
      backendTarget: run.backendTarget,
      intent: run.intent,
      startedAtMs: run.startedAtMs,
      finishedAtMs,
    };

    try {
      await this.finishRun(
        runId,
        { status: 'failed', summary, finishedAtMs },
        { output, isError: true },
      );
    } finally {
      await settleExecutionRunController({
        runId,
        controller,
        controllers: this.controllers,
      });
      this.emitPublicStateUpdated(runId);
    }
  }

  private readRunProfileCatalog(runId: string): ExecutionRunProfileContributionCatalog {
    return this.controllers.get(runId)?.profileCatalog ?? this.executionRunProfileCatalog;
  }

  private async resolveExecutionRunProfileCatalog(backendTarget?: ExecutionRunManagerStartParams['backendTarget'], runId?: string,
    reuseLiveRuntimeOnly = false, runnerAgentTarget?: ExecutionRunManagerStartParams['runnerAgentTarget'],
    nativeRequester?: ExecutionRunManagerStartParams['nativeRequester'],
    secretReferenceOverlay?: SecretReferenceOverlayV1, scmRequesterAccountId?: string | null): Promise<Readonly<{
    profileCatalog: ExecutionRunProfileContributionCatalog;
    engineRegistry?: ResolvedCliEngineRegistry;
    release?: () => Promise<void>;
    providerLaunch?: ExecutionRunProviderLaunchServices;
    readNativeOfferedModel?: ExecutionRunManagerStartParams['readNativeOfferedModel'];
    nativeModelRegistry?: ResolvedContributionRegistry;
    prepareWorkspaceTarget?: PrepareExecutionRunWorkspaceTarget;
  }>> {
    const controller = runId ? this.controllers.get(runId) : undefined;
    const pinned = controller?.profileCatalog;
    // Materialization after retirement must acquire a new executable snapshot;
    // controls of the incumbent occurrence keep its admitted catalog instead.
    if (pinned && (!reuseLiveRuntimeOnly || (controller && !controller.cancelled && runId !== undefined
      && this.runs.get(runId)?.status === 'running'))) return { profileCatalog: pinned,
        readNativeOfferedModel: controller?.readNativeOfferedModel, nativeModelRegistry: controller?.nativeModelRegistry };
    const resolver = this.resolveExecutionRunProfileCatalogOption;
    if (!resolver) {
      return { profileCatalog: this.executionRunProfileCatalog };
    }
    const run = runId ? this.runs.get(runId) : undefined;
    const pickedSecrets = secretReferenceOverlay ?? run?.launch?.secretReferenceOverlay;
    const resolved = await resolver(backendTarget, runnerAgentTarget
      ?? (run ? resolveExecutionRunResumeBackendOptions({ run }).runnerAgentTarget : undefined),
      nativeRequester === undefined ? run?.nativeRequester : nativeRequester,
      pickedSecrets ? listSecretReferenceOverlayV1BindingNames(pickedSecrets) : run?.launch?.startEnvironment?.names,
      (scmRequesterAccountId === undefined ? readExecutionRunScmRequesterAccountId(run) : scmRequesterAccountId) ?? undefined);
    if (!isExecutionRunProfileCatalogResolution(resolved)) {
      throw executionRunContributionSnapshotUnavailable();
    }
    this.executionRunProfileCatalog = resolved.profileCatalog;
    return resolved;
  }

  constructor(opts: ExecutionRunHostBridgeOptions) {
    this.projectSetupOperations = createExecutionRunProjectSetupOperationOwner({ runs: this.runs,
      stop: runId => this.stop(runId), waitForChange: (runId, signal) => this.waitForRunStateChange(runId, signal),
      subscribe: listener => { this.runStateChangeWaiters.add(listener); return () => { this.runStateChangeWaiters.delete(listener); }; } });
    this.admitStart = opts.admitStart;
    this.restoreSavedTaskSettlement = opts.restoreSavedTaskSettlement;
    this.settleStart = opts.settleStart;
    this.parentProvider = opts.parentProvider;
    this.cwd = opts.cwd;
    this.sendAcp = opts.sendAcp;
    this.streamedTranscriptSession = opts.streamedTranscriptSession ?? null;
    this.transcriptWriter = opts.transcriptWriter ?? null;
    this.getNowMs = opts.getNowMs ?? (() => Date.now());
    this.boundedTimeoutMs =
      typeof opts.boundedTimeoutMs === 'number' && Number.isFinite(opts.boundedTimeoutMs) && opts.boundedTimeoutMs >= 1
        ? Math.floor(opts.boundedTimeoutMs)
        : null;
    this.maxTurns =
      typeof opts.maxTurns === 'number' && Number.isFinite(opts.maxTurns) && opts.maxTurns >= 1
        ? Math.floor(opts.maxTurns)
        : null;
    this.budgetRegistry = opts.budgetRegistry ?? null;
    this.getPermissionRequestStore = typeof opts.getPermissionRequestStore === 'function'
      ? opts.getPermissionRequestStore
      : null;
    this.happyHomeDir = typeof opts.happyHomeDir === 'string' && opts.happyHomeDir.trim().length > 0
      ? opts.happyHomeDir.trim()
      : configuration.happyHomeDir;
    this.sessionInteractionHost = opts.sessionInteractionHost ?? null;
    this.readMachineMetadataSnapshot = opts.readMachineMetadataSnapshot;
    this.prepareRunTeamCredentialProviderBinding = opts.prepareRunTeamCredentialProviderBinding ?? null;
    this.reviewComments = opts.reviewComments;
    this.reportArtifacts = opts.reportArtifacts;
    this.checkConnectedServicesGenerationCurrent = opts.checkConnectedServicesGenerationCurrent;
    this.readModelWithdrawal = opts.readModelWithdrawal;
    this.machineId = typeof opts.machineId === 'string' && opts.machineId.trim().length > 0
      ? opts.machineId.trim()
      : null;
    this.runtimeAccountId = opts.runtimeAccountId;
    this.startedSessionReturns = createStartedSessionReturnObserver({
      signal: AbortSignal.any([this.reportPublicationShutdown.signal, this.homeRefused.signal]),
      readScope: async () => {
        const host = this.sessionInteractionHost;
        const accountId = this.runtimeAccountId;
        const serverBaseUrl = host?.session.getServerBinding?.().serverUrl;
        if (!accountId || !serverBaseUrl) return null;
        const credentials = await host?.readOwnerAccountCredentials?.();
        return credentials && readAccountIdFromToken(credentials.token) === accountId
          ? { accountId, serverBaseUrl, credentials } : null;
      },
      setProgress: updateRetainedExecutionRunStartedSession,
      recoverReturns: () => {
        void this.recoverWorkerUpdates({ startedSessionSourceReconnected: true }).catch(() =>
          logger.warn('[EXECUTION RUN] Could not reconcile returns'));
      },
      publish: async (runId, child, report) => {
        const session = this.sessionInteractionHost?.session;
        if (!session?.enqueueSessionUserMessageWithDisposition) return 'unavailable';
        const { sessionId } = session;
        const starter = { kind: 'execution_run', sessionId, runId,
          ...(child.requestLocalId ? { requestLocalId: child.requestLocalId } : {}) } as const;
        const route = await this.routeWorkerReturn({
          starter, requesterAccountId: child.actionRequestAttributionV1?.requester?.accountId ?? this.runtimeAccountId,
          isTerminal: true, retry: () => this.recoverWorkerUpdates({ retiredSessionReturnStarter: runId }),
        });
        if (route.kind === 'openable') return route.reason === 'starter_unavailable' ? 'unavailable' : 'closed';
        const recipientRunId = route.recipient.kind === 'execution_run' ? route.recipient.runId : undefined;
        const delivery = recipientRunId ? route.delivery : { v: 1, kind: 'enqueue' } as const;
        if (!delivery) return 'unavailable';
        const source = { sourceSessionId: child.sessionId, sourceTurn: report.sourceTurn };
        const localId = deriveStartedSessionTurnReturnLocalIdV1(source);
        const returnedAnswer: SessionInputReturnedAnswerV1 = {
          startedWork: { kind: 'session', sessionId, localId, ...source },
          ...(route.meantFor ? { meantFor: route.meantFor }
            : child.requestLocalId ? { requestSessionId: sessionId, requestLocalId: child.requestLocalId } : {}),
          delivery: 'wake',
          outcome: report.sourceTurn.status === 'completed' ? 'answer' : report.sourceTurn.status,
          ...(report.finishedAtMs === undefined ? {} : { finishedAtMs: report.finishedAtMs }),
        };
        return await this.enqueueExecutionRunReturn(session.enqueueSessionUserMessageWithDisposition.bind(session),
          recipientRunId, delivery, {
            sessionId, localId, update: route.meantFor ? { ...report.update, meantFor: route.meantFor } : report.update,
            actionRequestAttributionV1: child.actionRequestAttributionV1,
            causalPermissionAuthority: child.causalPermissionAuthority,
          }, returnedAnswer, undefined);
      },
    });
    this.resolveProvidersFeatureEnabled = opts.resolveProvidersFeatureEnabled;
    this.resolveAccountSettingsSnapshot = opts.resolveAccountSettingsSnapshot;
    this.resolveAccountSettings = opts.resolveAccountSettings;
    this.resolveRunReportPolicy = opts.resolveRunReportPolicy;
    this.resolveManagedPurposeBindingIntent = opts.resolveManagedPurposeBindingIntent;
    this.resolveManagedPurposeBindingIntentSelection = opts.resolveManagedPurposeBindingIntentSelection;
    this.managedProviderAccountAuthority = opts.managedProviderAccountAuthority;
    this.connectedAccountProviderLaunch = opts.connectedAccountProviderLaunch;
    this.readModelProjection = opts.readModelProjection;
    this.prepareManagedEndpoint = opts.prepareManagedEndpoint;
    this.onPublicStateUpdated = typeof opts.onPublicStateUpdated === 'function' ? opts.onPublicStateUpdated : null;
    this.onDetachedRunTranscriptChanged = opts.onDetachedRunTranscriptChanged;
    this.onVoiceAgentWelcomed = typeof opts.onVoiceAgentWelcomed === 'function' ? opts.onVoiceAgentWelcomed : null;
    this.executionRunProfileCatalog = opts.executionRunProfileCatalog ?? buildExecutionRunProfileCatalog();
    this.resolveExecutionRunProfileCatalogOption = typeof opts.resolveExecutionRunProfileCatalog === 'function'
      ? opts.resolveExecutionRunProfileCatalog
      : null;
    const resolveAccountSettings = opts.resolveAccountSettings ?? (async () => null);
    const resolveVoicePromptPreparation = opts.resolveVoicePromptPreparation
      ?? (async ({
        settings,
        profileId,
        sessionId,
        workingDirectory,
        signal,
      }: Readonly<{
        settings?: unknown;
        profileId?: string | null;
        sessionId?: string | null;
        workingDirectory?: string | null;
        signal?: AbortSignal;
      }>) => await resolveCliVoicePromptPreparation({ settings, profileId, sessionId, directory: workingDirectory ?? undefined, signal }));

    this.voiceAgentManager = new VoiceAgentManager({
      createRuntime: ({ backendTarget, backendId, modelId, permissionIntent, start, connectedServices, functionTools }) => {
        try {
          return this.createExecutionRunRuntime({
            ...(functionTools ? { functionTools } : {}),
            backendId,
            backendTarget,
            modelId,
            permissionMode: permissionIntent,
            ...(start ? { start } : {}),
            ...(connectedServices !== undefined ? { connectedServices } : {}),
          });
        } catch (e) {
          // Backend init failures should surface as "unsupported" so callers can fall back to
          // alternate voice engines. If the backend already classified the error, preserve it.
          if (e instanceof VoiceAgentError) throw e;
          const message = e instanceof Error ? e.message : 'unsupported';
          throw new VoiceAgentError('VOICE_AGENT_UNSUPPORTED', message);
        }
      },
      resolvePromptPreparation: async ({ voiceAgentId, profileId, sessionId, workingDirectory, signal }) => {
        const run = this.runs.get(voiceAgentId);
        const authorization = run?.executionAuthorization;
        if (sessionId && authorization && startsEncryptedForeignRunV1(authorization.binding)) {
          signal?.throwIfAborted();
          const requester = readRequesterAccountActionContext(authorization);
          if (!requester || run?.status !== 'running' || run.sessionId !== sessionId) {
            throw createExecutionRunCodedError('execution_run_not_allowed', 'The Voice Run is unavailable');
          }
          const startContent = requester.runSignIns?.startContent;
          const prompts = startContent?.kind === 'direct' ? startContent.content.prompts : undefined;
          const { settings, scopeKey } = createWithheldRequesterAccountSettings(requester.credentials, 0);
          return {
            systemAppendBlocks: [...prompts?.inheritedBlocks ?? [], ...prompts?.sessionBlocks ?? []],
            disabledActionIds: listDisabledActionIdsForSurface('voice', createActionSettingsProvider({
              scopeKey, getAccountSettings: () => settings,
            })),
            memoryRecallGuidanceEnabled: false,
          };
        }
        if (sessionId && opts.resolveProtectedVoicePromptPreparation) {
          if (run?.status !== 'running' || run.sessionId !== sessionId) {
            throw createExecutionRunCodedError('execution_run_not_allowed', 'The Voice Run is unavailable');
          }
          return await opts.resolveProtectedVoicePromptPreparation({ sessionId,
            requesterAccountId: resolveExecutionRunRequesterAccountId(run), authorization: run.executionAuthorization, signal });
        }
        const settings = await resolveAccountSettings();
        return await resolveVoicePromptPreparation({
          settings,
          profileId,
          sessionId,
          workingDirectory: workingDirectory ?? this.cwd,
          ...(signal ? { signal } : {}),
        });
      },
      responseTimeoutMs: configuration.voiceAgentResponseTimeoutMs,
      onIdleReaped: this.handleVoiceAgentIdleReaped.bind(this),
      onTerminalFailure: this.handleVoiceAgentTerminalFailure.bind(this),
      onActivityChanged: (voiceAgentId, cause) => {
        // The Run's start or resume publishes readiness together with its
        // applied Voice configuration and resume handle.
        if (cause === 'start_completed') return;
        const run = this.runs.get(voiceAgentId);
        const controller = this.controllers.get(voiceAgentId);
        if (
          run?.status !== 'running'
          || controller?.kind !== 'voice_agent'
          || controller.cancelled
          || controller.voiceAgentId !== voiceAgentId
        ) return;
        this.emitPublicStateUpdated(voiceAgentId);
      },
      onResumeHandleChanged: (voiceAgentId, resumeHandle) => {
        const run = this.runs.get(voiceAgentId);
        const controller = this.controllers.get(voiceAgentId);
        if (
          run?.status !== 'running'
          || controller?.kind !== 'voice_agent'
          || controller.cancelled
          || controller.voiceAgentId !== voiceAgentId
        ) return;
        this.runs.set(voiceAgentId, { ...run, resumeHandle });
        this.emitPublicStateUpdated(voiceAgentId);
      },
      ...(this.sessionInteractionHost?.prepareAccountVoiceFollowContext
        ? { prepareFollowContext: this.sessionInteractionHost.prepareAccountVoiceFollowContext }
        : {}),
    });
    this.unsubscribeRetainedRunExpiry = subscribeToRetainedExecutionRunExpiry(expired => {
      const current = this.runs.get(expired.runId);
      if (current && current.status === expired.status && current.finishedAtMs === expired.finishedAtMs
        && current.retentionPolicy === expired.retentionPolicy) {
        this.removeRunProjection(expired.runId);
      }
    });
    this.unsubscribeHomeConnection = this.sessionInteractionHost?.session.subscribeToSessionConnectionState?.(state => {
      if (state.phase !== 'auth_failed') return;
      this.homeRefused.abort();
      for (const controller of this.controllers.values()) {
        if (controller.kind === 'backend') endExecutionRunHomeDeliveryWait(controller);
      }
    });
  }

  private ensurePermissionResponseTargetHandlerRegistered(): void {
    const store = this.getPermissionRequestStore?.() ?? null;
    if (!store || this.permissionResponseTargetStore === store) return;

    this.unregisterPermissionStoreHandlers?.();
    this.permissionResponseTargetStore = null;
    this.unregisterPermissionStoreHandlers = null;

    const unregisterResponse = store.registerResponseTargetHandler('execution_run_host_bridge', (
      dispatch: AgentStateResponseTargetDispatch,
      liveQuestionAnswer?: LiveQuestionAnswer,
    ) => {
      return this.handleExecutionRunPermissionResponseTargetDispatch(dispatch, liveQuestionAnswer);
    }, { application: 'beforeCompletion' });
    const unregisterChanges = store.subscribeToRunRequestChanges?.(({ runId, controllerOccurrenceId }) => {
      const controller = this.controllers.get(runId);
      if (controller?.kind === 'backend' && controller.controllerOccurrenceId === controllerOccurrenceId) {
        this.observeQuietRunPermissionWait(runId, controller);
        this.emitPublicStateUpdated(runId);
      }
    });
    this.unregisterPermissionStoreHandlers = () => {
      unregisterChanges?.();
      unregisterResponse();
    };
    this.permissionResponseTargetStore = store;
  }

  private async handleExecutionRunPermissionResponseTargetDispatch(
    dispatch: AgentStateResponseTargetDispatch,
    liveQuestionAnswer?: LiveQuestionAnswer,
  ): Promise<boolean> {
    const responseTarget = readExecutionRunPermissionResponseTargetFromDispatch(dispatch);
    if (!responseTarget) return false;
    if (!this.isExactExecutionRunPermissionRequestIdentity(dispatch.requestId, responseTarget)) return false;

    const response = readExecutionRunPermissionResponseFromDispatch(dispatch, liveQuestionAnswer);
    if (response === null) return false;
    const approved = typeof response === 'boolean' ? response
      : response.decision !== 'denied' && response.decision !== 'abort';

    const result = await this.respondToPermissionRequest(responseTarget.runId, {
      requestId: responseTarget.providerRequestId,
      approved,
      ...(typeof response === 'object' ? { response } : {}),
      responseTarget,
    });
    return result.delivery?.delivered === true;
  }

  private isExactExecutionRunPermissionRequestIdentity(
    requestId: string,
    target: ExecutionRunParentSessionPermissionResponseTarget,
  ): boolean {
    if (!target.controllerOccurrenceId) return false;
    return requestId === buildRunScopedExecutionPermissionRequestId({
      runId: target.runId,
      controllerOccurrenceId: target.controllerOccurrenceId,
      providerRequestId: target.providerRequestId,
    });
  }

  private bindDetachedPermissionInput(
    controller: ExecutionRunBackendController,
    localInputId: string,
    store: ExecutionRunPermissionRequestStore,
    turnId?: string,
  ): void {
    bindExecutionRunInputPermissionStore(controller, { localInputId, store, ...(turnId ? { turnId } : {}) },
      (dispatch, liveQuestionAnswer) => this.handleExecutionRunPermissionResponseTargetDispatch(dispatch, liveQuestionAnswer));
  }

  private resolvePermissionRequestStore(): ExecutionRunPermissionRequestStore | null {
    this.ensurePermissionResponseTargetHandlerRegistered();
    return this.permissionResponseTargetStore ?? this.getPermissionRequestStore?.() ?? null;
  }

  private bindInvocationAccountSettingsSnapshot(ingress?: import('@/api/rpc/types').RpcHandlerContext) {
    const resolver = this.resolveAccountSettingsSnapshot;
    return resolver?.forInvocation ? resolver.forInvocation(ingress) : resolver;
  }

  /** The settings of whoever asks: their admitted custody, or this host's Account when nobody else is named. */
  private readRequesterSettingsOperation(
    authorization: ExternalActionExecutionAuthorizationV1 | undefined,
    accountSnapshotResolver: AccountSettingsSnapshotResolver | undefined,
    requesterAccountId = authorization?.binding.accountId,
  ) {
    return readRequesterAccountActionContext(authorization)?.savedSecretOperationContext
      ?? (!isScopedDetachedRunAuthorization(authorization)
        && (requesterAccountId === undefined || requesterAccountId === this.runtimeAccountId)
        ? accountSnapshotResolver?.readOperationContext?.() ?? undefined : undefined);
  }

  private prepareVoiceReplaySummaryExecution(
    current: ExecutionRunManagerStartParams,
    accountSnapshotResolver: AccountSettingsSnapshotResolver | undefined,
  ): NonNullable<ExecutionRunProfilePrepareStartParams['replaySummaryExecution']> {
    const authorization = current.requesterExecutionAuthorization ?? readRunRequesterAuthorization(current.projectLaunchContext?.ingress);
    const requesterAccountId = authorization?.binding.accountId ?? current.projectLaunchContext?.ingress?.machineAdmission?.actorAccountId
      ?? current.requesterWorkAttributionV1?.accountId;
    const home = current.promptCredentials?.requesterSessionCredentialScope;
    const readOperation = () => this.readRequesterSettingsOperation(authorization, accountSnapshotResolver, requesterAccountId);
    return {
      signal: current.signal,
      deps: {
        readCandidates: async () => {
          const operation = readOperation();
          const settings = operation?.readSnapshot()?.settings;
          // Without the asking person's settings nothing is chosen for them; recent messages remain.
          if (!settings && requesterAccountId !== undefined && requesterAccountId !== this.runtimeAccountId) {
            return { candidates: [], unavailableAgents: [] };
          }
          return readLlmTaskRunnerCandidatesOnThisMachine({ credentials: current.promptCredentials,
            savedSecretOperationContext: operation, signal: current.signal }, settings);
        },
        executeStart: this.bindReplaySummaryStart({
          current, authorization, serverId: home?.serverId, serverUrl: home?.serverHttpBaseUrl,
          resolveAccountSettings: () => readOperation()?.readSnapshot()?.settings ?? null,
        }),
      },
    };
  }

  private bindReplaySummaryStart({
    current, authorization, serverId, serverUrl, resolveAccountSettings,
  }: Readonly<{
    current: ExecutionRunManagerStartParams;
    authorization: ExternalActionExecutionAuthorizationV1 | undefined;
    serverId: string | undefined;
    serverUrl: string | undefined;
    resolveAccountSettings: () => NonNullable<ExecutionRunManagerStartParams['accountSettings']> | null;
  }>): EphemeralExecutionRunTextPromptStartAction {
    return async (input, context) => {
      const { createExecutionRunRpcActionExecutor } = await import('@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction');
      const { resolveExecutionRunPolicy } = await import('@/agent/executionRuns/policy/executionRunPolicy');
      const outsideSession = current.sessionId === null;
      let childRunId: string | undefined;
      try {
        return await createExecutionRunRpcActionExecutor({
          manager: this,
          policy: resolveExecutionRunPolicy(),
          isExecutionRunsEnabled: () => true,
          context: {
            sessionId: current.sessionId,
            cwd: current.cwd ?? this.cwd,
            ...(this.machineId ? { machineId: this.machineId } : {}),
            serverId,
            serverUrl,
            runtimeAccountId: this.runtimeAccountId,
            attachedRequesterAuthorization: authorization,
            admittedReplayRequester: {
              admittedAccountId: current.admittedAccountId,
              admittedWithoutAccount: current.admittedWithoutAccount,
              requesterWorkAttributionV1: current.requesterWorkAttributionV1,
              nativeRequester: current.nativeRequester,
              guestWorkKey: current.guestWorkKey,
            },
            ...(outsideSession && current.projectLaunchContext
              ? { resolveProjectLaunchContext: async () => current.projectLaunchContext ?? null } : {}),
            resolveAccountSettings,
          },
        }).execute('execution.run.start', outsideSession ? { ...input, sessionId: null } : input, {
          ...context,
          onExecutionRunStarted: runId => { childRunId = runId; context.onExecutionRunStarted?.(runId); },
          // The transcript source can be an earlier carrier. The child belongs to this start's scope.
          defaultSessionId: current.sessionId ?? undefined,
          ...(outsideSession ? { callerInputAuthorization: authorization,
            externalActionExecutionAuthorization: authorization, externalActionContinuation: true } : {}),
        });
      } finally {
        if (context.signal?.aborted && childRunId) {
          // Aborting observation leaves a generic Run alone. This summary belongs to the replay.
          const runId = childRunId;
          const reportStopFailure = () => logger.warnLocalFile('[EXECUTION RUN] Could not stop replay summary', { runId });
          await this.stop(runId).then(result => {
            if (!result.ok) reportStopFailure();
          }, reportStopFailure);
        }
      }
    };
  }

  private async prepareBackgroundTaskStart(
    task: Exclude<ReturnType<typeof readExecutionRunBackgroundTaskIdV1>, 'memory_hints' | undefined>,
    request: ExecutionRunIngressStartParams,
    accountSnapshotResolver?: AccountSettingsSnapshotResolver,
    authorization?: ExternalActionExecutionAuthorizationV1,
    callerConstraints?: ExecutionRunStartCaller,
  ): Promise<ExecutionRunManagerStartParams> {
    const requester = readRequesterAccountActionContext(authorization);
    if (!requester && !hasInstalledRuntimeAccountCustody(request.projectLaunchContext?.ingress?.machineAdmission, authorization)) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_context_unavailable',
        error: 'Requester account settings are unavailable.' });
    }
    const operation = requester?.savedSecretOperationContext ?? accountSnapshotResolver?.readOperationContext?.() ?? undefined;
    const snapshot = operation ? operation.readSnapshot() : await accountSnapshotResolver?.({ signal: request.signal });
    if (operation && !snapshot) throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_context_unavailable',
      error: 'Requester account settings are unavailable.' });
    const settings = snapshot?.settings ?? accountSettingsParse(request.accountSettings ?? {});
    const requestedTarget = request.runnerAgentTarget ?? request.backendTarget;
    let model: SessionModelRef | undefined;
    if (request.teamCredentialModel) {
      const { kind: _kind, ...ref } = request.teamCredentialModel;
      model = { source: 'team_resource', ...ref };
    } else {
      model = request.modelSelection ?? (requestedTarget ? {
        agentTargetKey: resolveBackendTargetKeyV2(requestedTarget), providerConnectionId: null, modelId: request.modelId ?? 'default',
      } : undefined);
    }
    const choice = readBackgroundRunTaskChoice({ task, settings, invocationChoice: model ? {
      v: 1, modelSelection: model, connectedServices: request.connectedServices,
      sessionConfigOptionOverrides: request.sessionConfigOptionOverrides,
    } : undefined });
    const parentHost = this.sessionInteractionHost;
    const parent = parentHost && parentHost.session.sessionId === request.sessionId
      ? resolveBackendTargetFromSessionMetadata(parentHost.session.getMetadataSnapshot()) : null;
    const titleContext = task === 'session_title' && request.intentInput && typeof request.intentInput === 'object'
      && 'input' in request.intentInput ? SessionTitleTaskInputV1Schema.safeParse(request.intentInput.input).data : undefined;
    const selected = await resolveLlmTaskRunnerOnThisMachine({ task, choice, signal: request.signal,
      sessionAgentTargetKey: parent ? resolveBackendTargetKeyV2(parent) : titleContext?.sessionAgentTargetKey,
      readCandidates: () => readLlmTaskRunnerCandidatesOnThisMachine({ credentials: operation?.credentials ?? request.promptCredentials,
        machineId: this.machineId ?? undefined, savedSecretOperationContext: operation, signal: request.signal }, settings) });
    if (!selected.ok) throw createActionExecuteFailureError({ ok: false, errorCode: selected.errorCode,
      error: selected.reason === 'no_ready_agent' ? 'No Agent is ready to run this task.' : 'No ready Agent offers a model for this task.',
      details: { llmTaskRunner: projectLlmTaskRunnerResolutionWireV1(selected) } });
    const { runner } = selected;
    const target = parseBackendTargetKeyV2(runner.modelSelection.agentTargetKey);
    const backendTarget = resolveExecutionRunRuntimeBackendTarget(target);
    if (!backendTarget) throw createExecutionRunCodedError('target_unavailable', 'The task runner Agent is unavailable.');
    const prepared = {
      ...request, accountSettings: settings, backendTarget,
      runnerAgentTarget: target.kind === 'agent' ? target : undefined,
      modelId: runner.modelSelection.modelId, modelSelection: undefined, teamCredentialModel: undefined,
      ...projectSessionModelRefToExecutionModelSelection(runner.modelSelection),
      connectedServices: runner.connectedServices, connectedServicesDefaultServiceIds: undefined,
      sessionConfigOptionOverrides: runner.sessionConfigOptionOverrides, childSelection: undefined,
      permissionMode: runner.permissionMode ?? 'no_tools',
      roleId: undefined, resolvedRole: undefined, launchProfileId: undefined, profileId: undefined,
      initialContext: undefined, initialInput: undefined, structuredInput: undefined, resultContract: undefined,
    } satisfies ExecutionRunManagerStartParams;
    const denied = callerConstraints && refuseExecutionRunStartOutsideCallerGrantV1(prepared, callerConstraints);
    if (denied) throw createActionExecuteFailureError(denied);
    return prepared;
  }

  private bindReviewProjectInstructionRead(
    run: ExecutionRunState | undefined,
    cwd: string,
    launch: ExecutionRunProjectLaunchContext | undefined,
    accountSettings: ExecutionRunRuntimeCreateOptions['resolveAccountSettingsSnapshot'],
  ): ExecutionRunNativeInputContext['readReviewProjectInstructions'] {
    const { machineId, runtimeAccountId: accountId } = this;
    if (run?.intent !== 'review' || !machineId || !accountId
      || resolveExecutionRunLaunchAuthority({ run, launch, installedAccountId: accountId }) !== 'installed_account'
      || !hasInstalledRuntimeAccountCustody(launch?.ingress?.machineAdmission,
        run.sessionId === null ? undefined : run.executionAuthorization)) return undefined;
    return async signal => {
      const operation = accountSettings?.readOperationContext?.();
      if (!operation || operation.settingsWithheld || operation.accountMaterialWithheld
        || isSignedInOnAnotherAccountsMachine(operation.credentials)
        || !admitOwnMachineAccount(operation.credentials, accountId, undefined)
        || (operation.machineAdmission && !isCustodianRequesterAdmission({
          machineAdmission: operation.machineAdmission, accountId,
        }))) return [];
      const { readReviewProjectInstructions } = await import('@/agent/prompting/coding/sessionProjectPromptStack');
      return readReviewProjectInstructions({
        credentials: operation.credentials, operationContext: operation,
        metadata: { path: cwd }, machineId, accountId, directory: cwd, signal,
      });
    };
  }

  private createExecutionRunRuntime(opts: ExecutionRunRuntimeCreateOptions): ExecutionRunHostRuntime {
    let toolNormalizationSource: ExecutionRunHostRuntime['toolNormalizationSource'];
    const run = opts.runId ? this.runs.get(opts.runId) : undefined;
    const cwd = opts.cwd ?? opts.start?.cwd ?? this.cwd;
    const retainPreparedReviewWork = async (runId: string,
      member?: ExecutionRunState['reviewWorkMember'], ready = true) => {
      const current = this.runs.get(runId);
      if (!current) throw new Error('Review Run disappeared before retaining its checkpoint.');
      const checkpoint = { ...current, ...(member ? { reviewWorkMember: member } : {}),
        ...(ready ? { reviewWorkPreparedCwd: cwd } : {}) };
      this.runs.set(runId, checkpoint);
      await this.enqueueMarkerWrite(runId, () => retainExecutionRunState(checkpoint));
    };
    const runScope = run?.sessionId;
    const scope = (
      (typeof runScope === 'string' && runScope.trim().length > 0)
      || (runScope === undefined && opts.start?.intent === 'voice_agent')
    ) ? 'session_owned' as const : 'detached' as const;
    // A detached Voice occurrence can replace its chat runtime and open a separate
    // commit runtime. The Run owns all of their processes until each settles.
    const nativeProcessOwner = (() => {
      if (scope !== 'detached' || run?.intent !== 'voice_agent') return undefined;
      const controller = this.controllers.get(run.runId);
      if (controller?.kind !== 'voice_agent' || controller.cancelled
        || controller.controllerOccurrenceId !== opts.controllerOccurrenceId) {
        throw createExecutionRunCodedError('execution_run_not_allowed', 'Voice Agent Run occurrence is no longer current');
      }
      return controller.nativeProcessOwner ??= createNativeProcessCustodyForHost();
    })();
    const happierSessionId = scope === 'session_owned'
      ? (typeof runScope === 'string' && runScope.trim().length > 0
        ? runScope
        : this.sessionInteractionHost?.session.sessionId)
      : undefined;
    const readPermissionStore = () => {
      if (runScope !== null) return this.resolvePermissionRequestStore();
      const controller = opts.runId ? this.controllers.get(opts.runId) : null;
      return controller?.kind === 'backend' && !controller.cancelled
        && controller.controllerOccurrenceId === opts.controllerOccurrenceId
        ? controller.currentInputPermissionRequestStore?.store ?? null
        : null;
    };
    const readOwnTurnWorkAuthority = (turnId: string | null) => {
      if (!opts.runId) return undefined;
      const run = this.runs.get(opts.runId);
      const controller = this.controllers.get(opts.runId);
      if (run?.status !== 'running' || controller?.kind !== 'backend' || controller.cancelled
        || controller.controllerOccurrenceId !== opts.controllerOccurrenceId) return undefined;
      const report = run.sessionId === null ? controller.detachedReport?.turn : controller.currentInputTurn;
      if (report?.state !== 'active' || report.inputIds.length !== 0) return undefined;
      if (turnId !== null ? report.turnId !== turnId
        : run.sessionId === null && (controller.currentInputTurn || controller.turnInFlight)) return undefined;
      return narrowWorkAuthority(readExecutionRunWorkAuthority(run, run.launch?.workPermissionAuthority), run.permissionMode);
    };
    const readWorkflowController = () => {
      const controller = opts.runId ? this.controllers.get(opts.runId) : undefined;
      return scope === 'detached' && controller?.kind === 'backend'
        && controller.controllerOccurrenceId === opts.controllerOccurrenceId
        && (controller.workflowRunId || controller.workflowObservation?.workflowRunId)
        ? controller : undefined;
    };
    // An attached Run with captured requester custody must use the requesting Account.
    const attachedRequester = scope === 'session_owned' ? run?.executionAuthorization : undefined;
    const requesterCustody = readRequesterAccountActionContext(attachedRequester);
    const usesSessionAccount = hasInstalledRuntimeAccountCustody(undefined, attachedRequester);
    const sessionAccountSnapshotResolver = Object.hasOwn(opts, 'resolveAccountSettingsSnapshot')
      ? opts.resolveAccountSettingsSnapshot
      : this.bindInvocationAccountSettingsSnapshot(opts.projectLaunchContext?.ingress);
    // Both direct Provider launch and the daemon service check this snapshot's
    // Account scope before opening the selected credential.
    const launchAuthority = resolveExecutionRunLaunchAuthority({
      run, launch: opts.projectLaunchContext, installedAccountId: this.runtimeAccountId,
    });
    const requesterIngress = opts.projectLaunchContext?.ingress;
    const readReviewInstructions = this.bindReviewProjectInstructionRead(
      run, cwd, opts.projectLaunchContext, sessionAccountSnapshotResolver);
    const carriesRequester = readRunRequesterAuthorization(requesterIngress) || requesterIngress?.requesterSessionBootstrap
      || (scope === 'detached' && run?.executionAuthorization);
    const workflow = requesterIngress?.requesterSessionBootstrap;
    const starterAuthorization = run?.executionAuthorization ?? readRunRequesterAuthorization(requesterIngress);
    const starter = readRequesterAccountActionContext(starterAuthorization);
    const scopedRequester = scope === 'detached' && isScopedDetachedRunAuthorization(starterAuthorization);
    const runSignIns = starter?.runSignIns ?? readScopedRunSignIns(starterAuthorization);
    // A detached Run opens a shared model as the person who started it: with their sign-in, or with the key their device
    // sent for exactly that model. Otherwise it refuses: this Machine's Account answers only for its own person.
    const prepareInstalledTeamModel = this.prepareRunTeamCredentialProviderBinding;
    const ownScopedRun = scopedRequester && starterAuthorization?.binding.accountId === this.runtimeAccountId;
    const prepareTeamModel: ExecutionRunTeamCredentialProviderBindingPreparer | null =
      prepareInstalledTeamModel && scope === 'detached' && launchAuthority === 'requester' && !ownScopedRun ? async request => {
        const operation = request.providerSettingsOperationContext
          ?? workflow?.savedSecretOperationContext ?? starter?.savedSecretOperationContext;
        const sent = workflow ? undefined : runSignIns?.teamModel;
        const lent = sent && isDeepStrictEqual(sent.selection, request.selection) ? sent : undefined;
        if (operation) return await prepareInstalledTeamModel({ ...request, providerSettingsOperationContext: operation,
          ...(lent ? { lentDirectMaterial: lent.payload } : {}) });
        const openStepModel = readExecutionRunWorkflowObservationSink(
          requesterIngress?.localActionContext?.executionRunWorkflowObservationSink)?.openTeamModelReads;
        // A Workflow step reads and opens its confirmed model the way its Session would: signed by the Home for that step.
        if (!lent && openStepModel && request.selection) {
          return await prepareInstalledTeamModel({ ...request, ...await openStepModel(request.selection) });
        }
        if (!lent) throw createExecutionRunCodedError('requester_account_context_unavailable',
          'This shared model needs the sign-in of the person who started the Run');
        // An encrypted person's Review sends no sign-in: the Home already decided on this model when their device opened it.
        const { agentTargetKey, modelId } = lent.selection;
        const effort = opts.sessionConfigOptionOverrides?.overrides[PROVIDER_REASONING_EFFORT_OPTION_ID]?.value;
        const admission = lent.directAdmission;
        return await prepareInstalledTeamModel({ ...request, lentDirectMaterial: lent.payload,
          acceptedDirectSelection: { agentTargetKey, modelId, ...(admission ? { directAdmission: {
            ...admission, ...(admission.reasoningEffort && typeof effort === 'string'
              ? { reasoningEffort: { ...admission.reasoningEffort, value: effort } } : {}) } } : {}) } });
      } : prepareInstalledTeamModel;
    const broughtAgents = workflow?.credentials.heldWorkflowRun
      ? { accountId: workflow.attribution.accountId, agents: workflow.credentials.heldWorkflowRun.birth.signIns?.ownAgents }
      : starterAuthorization && runSignIns && { accountId: starterAuthorization.binding.accountId, agents: runSignIns.ownAgents };
    const sentProviders = scope === 'detached' && starter?.runSignIns?.providers ? starter.runSignIns : undefined;
    const model = (workflow || sentProviders) && opts.modelSelection && createPersonalSessionModelSelection(opts.modelSelection, 0);
    const lentProvider = model && this.machineId
      ? workflow ? selectHeldWorkflowStepProvider(workflow.credentials, model, this.machineId)
        : selectWorkflowStepProviderV1(sentProviders, model, { machineId: this.machineId, own: false })
      : undefined;
    if (lentProvider && !lentProvider.ok && !workflow) {
      throw createExecutionRunCodedError(lentProvider.code, describeWorkflowStepProviderRefusalV1(lentProvider));
    }
    const broughtProvider = lentProvider?.ok ? {
      ...withRunProviderCredentials(lentProvider),
      ...(sentProviders && starter && !workflow ? { requesterOperation: starter.savedSecretOperationContext } : {}),
    } : undefined;
    const broughtContent = run?.broughtStartContent;
    const broughtMcpOperation = broughtContent?.mcp
      ? workflow?.savedSecretOperationContext ?? starter?.savedSecretOperationContext : undefined;
    const withComposerRequester: import('@/agent/executionRuns/registry/executionRunBackendTypes')
      .ExecutionRunBackendStartContext['withComposerRequester'] = launchAuthority === 'requester'
        ? async (consume) => {
            const operation = workflow?.savedSecretOperationContext ?? starter?.savedSecretOperationContext;
            if (!operation) {
              throw createExecutionRunCodedError(COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE, 'The admitted Run requester Account is unavailable');
            }
            return await consume(operation);
          }
        : undefined;
    // The pinned Session service opens the selected Provider for this admitted Account.
    const attachedReviewBinding = attachedRequester?.binding;
    const attachedReviewProviderScope = opts.providerLaunch && opts.modelSelection && isSessionModelRefSourceBound(opts.modelSelection)
      && attachedReviewBinding && isAdmittedReviewStartBindingV1(attachedReviewBinding)
      ? resolveAccountSettingsScopeKeyForAccount(attachedReviewBinding.accountId)
      : undefined;
    const accountSnapshotResolver: AccountSettingsSnapshotResolver | undefined = attachedReviewProviderScope
      ? Object.assign(async () => null, { admittedAccountScopeKey: attachedReviewProviderScope })
      : usesSessionAccount
      ? (launchAuthority !== 'requester' || carriesRequester ? sessionAccountSnapshotResolver : undefined)
      : requesterCustody ? Object.assign(async () => requesterCustody.savedSecretOperationContext.readSnapshot(), {
        readOperationContext: () => requesterCustody.savedSecretOperationContext,
      }) : undefined;
    // The Machine's purpose resolver selects from its installed Account. The
    // admitted requester must own that Account before a detached Run can use it.
    const canUseInstalledAccount = usesSessionAccount && (scope === 'session_owned'
        || (!scopedRequester && run && this.runtimeAccountId && resolveExecutionRunRequesterAccountId(run) === this.runtimeAccountId));
    const resolveManagedPurposeBindingIntentSelection = canUseInstalledAccount ? this.resolveManagedPurposeBindingIntentSelection : undefined;
    const start = opts.start;
    for (const value of Object.values(broughtContent?.toolKeys ?? {})) registerSessionTranscriptSecret(value);
    for (const value of Object.values(broughtContent?.project?.grant.secrets ?? {})) registerSessionTranscriptSecret(value);
    const admittedReviewRequesterId = run?.intent === 'review' && run.runClass === 'bounded'
      ? (run.admittedAccountId === undefined ? run.requesterWorkAttributionV1?.accountId : run.admittedAccountId)
      : undefined;
    const workflowUsageBound = start?.workflowUsageBound || Boolean(run?.originWorkflowRunId);
    const finiteAccountUsage = run && start && run.runClass === 'bounded' ? (() => {
      const ingress = opts.projectLaunchContext?.ingress;
      const admitted = run.executionAuthorization;
      const inbound = readRunRequesterAuthorization(ingress);
      const requesterAccountId = admitted?.binding.accountId ?? resolveExecutionRunRequesterAccountId(run)
        ?? inbound?.binding.accountId ?? ingress?.machineAdmission?.actorAccountId;
      const requester = readRequesterAccountActionTransportContext(admitted)
        ?? (inbound?.binding.accountId === requesterAccountId ? readRequesterAccountActionTransportContext(inbound) : null);
      const ownsSession = scope === 'session_owned' && (requesterAccountId === undefined
        ? usesSessionAccount : requesterAccountId === this.runtimeAccountId);
      if (ownsSession) return undefined;
      const bootstrap = ingress?.requesterSessionBootstrap ?? opts.projectLaunchContext?.requester?.bootstrap;
      const transport = requester ?? (bootstrap?.attribution.accountId === requesterAccountId ? bootstrap : undefined)
        ?? (!scopedRequester && requesterAccountId !== undefined && requesterAccountId === this.runtimeAccountId
          ? sessionAccountSnapshotResolver?.readOperationContext?.() : undefined);
      if (!transport || workflowUsageBound) return {};
      const { token } = transport.credentials;
      const attribution = run.requesterWorkAttributionV1;
      return {
        publish: createUsageObservationPublisher({ token, apiServerUrl: transport.serverHttpBaseUrl, emitUsageEvent: () => null }).publishAccountRuntime,
        ...(attribution ? { accountingAuthority: { token, serverId: attribution.serverId, machineId: attribution.machineId } } : {}),
      };
    })() : undefined;
    const sessionConfigurationMetadata = (() => {
      if (scope !== 'session_owned') return undefined;
      const metadata = this.sessionInteractionHost?.session.getMetadataSnapshot();
      const selectedTarget = opts.runnerAgentTarget ?? opts.backendTarget;
      return metadata && selectedTarget
        && areExecutionRunBackendTargetsEqual(resolveBackendTargetFromSessionMetadata(metadata), selectedTarget)
        ? metadata
        : undefined;
    })();
    const poolRef = opts.modelSelection && isSessionModelRefSourceBound(opts.modelSelection) ? opts.modelSelection : undefined;
    const contributes = opts.engineRegistry?.contributions;
    const canUsePool = opts.runId && canUseInstalledAccount && (launchAuthority === 'installed_account' || isUnnamedOwnerExecutionRun(run));
    const nativePoolAgent = !poolRef && !opts.teamCredentialModel
      ? opts.runnerAgentTarget ?? opts.backendTarget
      : undefined;
    const recordPoolTeamAccount = (
      selection: TeamCredentialProviderModelSelectionV1 | undefined,
      nativeModel?: PersonalSessionModelRef,
      replacedModelId?: string,
    ) => {
      const current = this.runs.get(opts.runId!);
      if (!selection && !current?.launch?.teamCredentialModel) return;
      // The Home asks this owner to attest the account while the broker opens.
      if (!current || current.status !== 'running') throw new Error('Execution-run pool account has no live run owner');
      const { teamCredentialModel: _previous, ...launch } = current.launch ?? {};
      const replacesLaunchModel = nativeModel && replacedModelId !== undefined && launch.modelId === replacedModelId
        && (!launch.modelSelection || areExecutionRunBackendTargetsEqual(launch.modelSelection.agentTargetKey, nativeModel.agentTargetKey));
      this.runs.set(current.runId, { ...current, launch: { ...launch,
        ...(selection ? { teamCredentialModel: selection } : {}),
        ...(nativeModel && (!launch.modelSelection || replacesLaunchModel) ? { modelSelection: nativeModel } : {}),
        ...(nativeModel && replacesLaunchModel ? { modelId: nativeModel.modelId } : {}),
      } });
    };
    const runtime = createExecutionRunBridgeRuntime({
      launchAuthority,
      readReviewProjectInstructions: readReviewInstructions,
      nativeSandbox: opts.nativeSandbox,
      ...(opts.functionTools ? { functionTools: opts.functionTools } : {}),
      onToolNormalizationSource: (source) => { toolNormalizationSource = source; },
      ...(scope === 'detached' && opts.runId ? { workflowActionContext: {
        readRunId: () => {
          const controller = readWorkflowController();
          return controller?.workflowRunId ?? controller?.workflowObservation?.workflowRunId;
        },
        fail: (error: Error) => { readWorkflowController()?.failureSignal?.fail(error); },
      } } : {}),
      ...(opts.runId ? { resolveProjectSetupOperation: () => this.resolveRunProjectSetupOperation(opts.runId!, opts.projectLaunchContext),
        onProjectSetupQuestion: (open: boolean) => {
          const controller = this.controllers.get(opts.runId!);
          if (controller?.kind !== 'backend') return;
          controller.projectSetupQuestionOpen = open;
          this.emitPublicStateUpdated(opts.runId!);
        } } : {}),
      ...(opts.projectLaunchContext ? { projectLaunchContext: opts.projectLaunchContext } : {}),
      ...(opts.projectContext ? { projectContext: opts.projectContext } : {}),
      ...(opts.projectSetupOperation ? { projectSetupOperation: opts.projectSetupOperation } : {}),
      cwd,
      scope,
      nativeProcessOwner,
      runId: opts.runId,
      readOwnTurnWorkAuthority,
      usageLimitRecoveryPreference: run?.launch?.usageLimitRecoveryPreference,
      runtimeAccountId: this.runtimeAccountId,
      ...(opts.actionRequestAttributionV1 ? { actionRequestAttributionV1: opts.actionRequestAttributionV1 } : {}),
      ...(opts.runId ? { readApprovalProfileSelection: () => {
        const run = this.runs.get(opts.runId!);
        return { approvalProfileId: run?.approvalProfileId ?? null,
          approvalProfileTeamOrGroupDerived: run?.approvalProfileTeamOrGroupDerived === true };
      } } : {}),
      ...(opts.controllerOccurrenceId ? { controllerOccurrenceId: opts.controllerOccurrenceId } : {}),
      ...(opts.callId ? { callId: opts.callId } : {}),
      ...(opts.sidechainId ? { sidechainId: opts.sidechainId } : {}),
      ...(opts.getPermissionRequestStore || runScope !== undefined ? {
        getPermissionRequestStore: () => {
          const store = readPermissionStore();
          if (!store || !opts.runId || (store === this.permissionResponseTargetStore && store.subscribeToRunRequestChanges)) return store;
          return observeExecutionRunPermissionStore(
            store, () => {
              this.observeQuietRunPermissionWait(opts.runId!);
              this.emitPublicStateUpdated(opts.runId!);
            }, opts.start?.publishDetachedRunTranscript,
          );
        },
      } : {}),
      backendId: opts.backendId,
      backendTarget: opts.backendTarget,
      runnerAgentTarget: opts.runnerAgentTarget,
      permissionMode: opts.permissionMode,
      workspaceWrites: opts.workspaceWrites,
      workflowTriggerAsk: opts.workflowTriggerAsk,
      ...(opts.reviewVerification ? { reviewVerification: opts.reviewVerification } : {}),
      ...(opts.causalPermissionAuthority
        ? { causalPermissionAuthority: opts.causalPermissionAuthority }
        : {}),
      modelId: opts.modelId,
      modelSelectionSource: opts.modelSelectionSource,
      ...(opts.backgroundTaskDirect ? { backgroundTaskDirect: opts.backgroundTaskDirect } : {}),
      onEffectiveEngine: (engine) => {
        const run = opts.runId ? this.runs.get(opts.runId) : null;
        if (run) {
          const meta = run.structuredMeta;
          this.runs.set(run.runId, { ...run, effectiveEngine: engine,
            ...(meta?.kind === 'side_question.v1' && meta.payload && typeof meta.payload === 'object' ? { structuredMeta: {
              ...meta, payload: { ...meta.payload, ...engine },
            } } : {}),
          });
        }
      },
      ...(opts.modelSelection ? { modelSelection: opts.modelSelection } : {}),
      ...(sessionConfigurationMetadata ? { sessionConfigurationMetadata } : {}),
      ...(opts.teamCredentialModel ? { teamCredentialModel: opts.teamCredentialModel } : {}),
      // Only the pool's owner decides which of its accounts pays for a Run.
      ...(poolRef && contributes && canUsePool ? {
        resolvePoolTeamAccount: async (signal: AbortSignal) => {
          const [{ resolvePoolRunTeamAccount, readOfferingPoolTarget }, { createAccountServerActionDeps }] = await Promise.all([
            import('@/session/services/poolTeamCredentialLaunch'), import('@/api/accountServerActionDeps')]);
          const { readModelProjection, machineId } = this;
          const connectedServices = opts.connectedServices ?? null;
          const decided = await resolvePoolRunTeamAccount({ contributes, ref: poolRef, connectedServices, signal,
            ...(readModelProjection && machineId ? { readOfferingTarget: async () => await readOfferingPoolTarget({
              ref: poolRef, connectedServices, machineId, readModelProjection, signal }) } : {}),
            readProviderSettings: async () => {
              const settings = await accountSnapshotResolver?.({ signal }) ?? null;
              return await prepareProviderSettingsForCli({ readSnapshot: () => settings, signal,
                operationContext: accountSnapshotResolver?.readOperationContext?.() ?? undefined });
            },
            openHome: async () => {
              const credentials = accountSnapshotResolver?.readOperationContext?.()?.credentials ?? await readStoredCredentials();
              if (!credentials) throw new SessionTeamCredentialLaunchUnavailableError();
              return { token: credentials.token,
                homeDomainAction: createAccountServerActionDeps({ token: credentials.token, credentials }).homeDomainAction };
            } });
          recordPoolTeamAccount(decided.teamCredentialModel);
          return decided;
        },
      } : {}),
      ...(nativePoolAgent && canUsePool ? { recordTeamPoolSelection: recordPoolTeamAccount } : {}),
      ...(opts.sessionConfigOptionOverrides
        ? { sessionConfigOptionOverrides: opts.sessionConfigOptionOverrides }
        : {}),
      ...(opts.secretReferenceOverlay
        ? { secretReferenceOverlay: opts.secretReferenceOverlay }
        : {}),
      ...(opts.secretReferenceEnvironment
        ? { secretReferenceEnvironment: opts.secretReferenceEnvironment }
        : {}),
      ...(broughtAgents ? { broughtAgents } : {}),
      ...(broughtProvider ? { broughtProvider } : {}),
      ...(run?.launchProfileId ? { presetId: run.launchProfileId,
        broughtPreset: opts.broughtPreset ?? (Array.isArray(runSignIns?.startEnvironments)
          ? runSignIns.startEnvironments.find(({ selection }) => selection.profileId === run.launchProfileId)?.launchProfile
          : undefined),
        presetInherited: run.launchProfileId === (this.sessionInteractionHost?.session.getMetadataSnapshot()?.profileId
          ?? requesterIngress?.localActionContext?.agentStartContext?.baseline.configuration?.profileId) } : {}),
      accountSettings: opts.accountSettings ?? null,
      ...(happierSessionId ? { happierSessionId } : {}),
      ...(opts.connectedServices !== undefined
        ? { connectedServices: opts.connectedServices }
        : {}),
      ...(opts.providerConnectedServices ? { providerConnectedServices: opts.providerConnectedServices } : {}),
      ...(opts.connectedServicesDefaultServiceIds && opts.connectedServicesDefaultServiceIds.length > 0
        ? { connectedServicesDefaultServiceIds: opts.connectedServicesDefaultServiceIds }
        : {}),
      start: start ? { ...start,
        ...(broughtContent ? { broughtContent } : {}),
        ...(broughtMcpOperation ? { broughtMcpOperation } : {}),
        ...(withComposerRequester ? { withComposerRequester } : {}),
        ...(admittedReviewRequesterId ? { admittedRequesterAccountId: admittedReviewRequesterId } : {}),
        ...(finiteAccountUsage ? { finiteAccountUsage } : {}),
        ...(workflowUsageBound ? { workflowUsageBound: true as const } : {}),
        ...(run?.intent === 'review' && run.runClass === 'bounded' && run.requesterWorkAttributionV1
          ? {
            openReviewWork: () => openFiniteReviewWork(run, cwd, () => retainPreparedReviewWork(run.runId)),
            prepareMemberReviewWork: async (member: NonNullable<ExecutionRunState['reviewWorkMember']>) => {
              const work = await prepareMemberFiniteReviewWork(run, cwd, member, () => retainPreparedReviewWork(run.runId, member));
              try { await retainPreparedReviewWork(run.runId, member, false); }
              catch (error) { await work.close(); throw error; }
              return work;
            },
          } : {}),
      } : null,
      happyHomeDir: this.happyHomeDir,
      ...(opts.engineRegistry ? { engineRegistry: opts.engineRegistry } : {}),
      ...(opts.providerLaunch ? { providerLaunch: opts.providerLaunch } : {}),
      ...(scope === 'session_owned' && this.sessionInteractionHost
        ? { sessionInteractionHost: this.sessionInteractionHost }
        : {}),
      ...(prepareTeamModel ? { prepareRunTeamCredentialProviderBinding: prepareTeamModel } : {}),
      ...(() => {
        const sessionOwnedRunScope = scope === 'session_owned' && opts.runId
          ? this.createSessionOwnedRunScope(opts.runId)
          : null;
        return sessionOwnedRunScope ? { sessionOwnedRunScope } : {};
      })(),
      ...(opts.runId ? { onConnectedServicesDefaultWarning: warning => {
        const current = this.runs.get(opts.runId!);
        if (!current || current.status !== 'running') return;
        this.runs.set(current.runId, { ...current, connectedServicesDefaultWarning: warning });
        this.emitPublicStateUpdated(current.runId);
      } } : {}),
      ...(opts.onConnectedServicesSelection
        ? { onConnectedServicesSelection: opts.onConnectedServicesSelection }
        : opts.runId
        ? {
            // Recorded before materialization, beside the registration hook
            // below: the Home asks this owner to attest the Run's own direct
            // Team material while that materialization is still running.
            onConnectedServicesSelection: (selection: ExecutionRunConnectedServicesSelectionReport) => {
              if (nativePoolAgent && canUsePool) recordPoolTeamAccount(undefined);
              const run = this.runs.get(opts.runId!);
              if (!run || run.status !== 'running') {
                throw new Error('Execution-run connected-services selection has no live run owner');
              }
              this.runs.set(run.runId, {
                ...run,
                launch: {
                  ...(run.launch ?? {}),
                  connectedServicesSelection: !opts.providerConnectedServices && opts.modelSelection && 'source' in opts.modelSelection
                    ? { v: 2, bindingsByServiceId: { ...opts.connectedServices?.bindingsByServiceId,
                      ...selection.connectedServicesBindings.bindingsByServiceId } }
                    : selection.connectedServicesBindings,
                  ...(selection.agentContribution
                    ? { connectedServicesSelectionAgent: selection.agentContribution }
                    : {}),
                },
              });
            },
          }
        : {}),
      ...(opts.onConnectedServicesRegistration
        ? { onConnectedServicesRegistration: opts.onConnectedServicesRegistration }
        : opts.runId
          ? {
              onConnectedServicesRegistration: async (registration: ExecutionRunConnectedServicesLaunchV1) => {
                if (registration.runKey !== opts.runId) {
                  throw new Error('Execution-run connected-services registration run key mismatch');
                }
                const run = this.runs.get(opts.runId!);
                if (!run || run.status !== 'running') {
                  throw new Error('Execution-run connected-services registration has no live run owner');
                }
                const runWithRegistration = {
                  ...run,
                  launch: {
                    ...(run.launch ?? {}),
                    ...((opts.modelSelection && 'source' in opts.modelSelection) || (nativePoolAgent && run.launch?.teamCredentialModel)
                      ? {} : { connectedServicesSelection: registration.connectedServicesBindings }),
                    connectedServicesRegistration: registration,
                  },
                };
                this.runs.set(run.runId, runWithRegistration);
                try {
                  await this.writeActivityMarker(run.runId, this.getNowMs(), { force: true });
                  const current = this.runs.get(run.runId);
                  if (
                    current !== runWithRegistration
                    || current.status !== 'running'
                    || current.launch?.connectedServicesRegistration !== registration
                  ) {
                    throw new Error(
                      'Execution-run connected-services registration is no longer current',
                    );
                  }
                } catch (error) {
                  if (this.runs.get(run.runId) === runWithRegistration) {
                    this.runs.set(run.runId, run);
                  }
                  throw error;
                }
              },
            }
          : {}),
      ...(this.machineId ? { machineId: this.machineId } : {}),
      ...(this.resolveProvidersFeatureEnabled
        ? {
            resolveProvidersFeatureEnabled:
              this.resolveProvidersFeatureEnabled,
          }
        : {}),
      ...(accountSnapshotResolver
        ? { resolveAccountSettingsSnapshot: accountSnapshotResolver }
        : {}),
      ...(this.resolveManagedPurposeBindingIntent ? { resolveManagedPurposeBindingIntent: this.resolveManagedPurposeBindingIntent } : {}),
      ...(resolveManagedPurposeBindingIntentSelection ? { resolveManagedPurposeBindingIntentSelection } : {}),
      managedProviderAccountAuthority: this.managedProviderAccountAuthority,
      connectedAccountProviderLaunch: canUseInstalledAccount ? this.connectedAccountProviderLaunch : undefined,
      ...(this.readModelProjection ? { readModelProjection: this.readModelProjection } : {}),
      ...(this.prepareManagedEndpoint ? { prepareManagedEndpoint: async (input) => {
        const runId = opts.runId;
        const controller = runId ? this.controllers.get(runId) : null;
        if (!runId || !controller || (controller.kind !== 'backend' && controller.kind !== 'voice_agent')
          || controller.controllerOccurrenceId !== opts.controllerOccurrenceId) {
          throw Object.assign(new Error('provider_authorization_changed'), { code: 'provider_authorization_changed' });
        }
        const signal = controller.kind === 'backend' ? controller.backend.getRuntimeLifetimeSignal() : input.signal;
        if (!signal) throw Object.assign(new Error('provider_authorization_changed'), { code: 'provider_authorization_changed' });
        const isCurrent = () => !signal.aborted && this.runs.get(runId)?.status === 'running'
          && isExecutionRunControllerCurrent({ runId, controller, controllers: this.controllers });
        if (!isCurrent()) throw Object.assign(new Error('provider_authorization_changed'), { code: 'provider_authorization_changed' });
        const acceptedRun = this.runs.get(runId);
        if (!acceptedRun) throw Object.assign(new Error('provider_authorization_changed'), { code: 'provider_authorization_changed' });
        return await this.prepareManagedEndpoint!({ ...input, agentId: acceptedRun.backendId,
          executionRunOccurrenceId: controller.controllerOccurrenceId, signal, isCurrent });
      } } : {}),
    });
    // An admitted Account Action can return before this lazy runtime opens.
    // Keep its private requester ports with the existing runtime lifetime,
    // including cold resume; currentness still checks the admitted authority.
    const releaseRequester = opts.projectLaunchContext?.forRunLifetime ? undefined
      : (requesterCustody ?? readRequesterAccountActionContext(opts.projectLaunchContext?.ingress?.callerInputAuthorization))?.retain()
        ?? opts.projectLaunchContext?.requester?.bootstrap.retain?.();
    const retainedRuntime = releaseRequester ? withExecutionRunHostRuntimeCleanup(runtime, releaseRequester) : runtime;
    // Preserve runtime accessors and the host's pending-permission projection.
    return Object.create(retainedRuntime, {
      toolNormalizationSource: { get: () => toolNormalizationSource },
      readPendingPermissionRequests: { value: () => {
        const controller = opts.runId ? this.controllers.get(opts.runId) : null;
        if (!controller || controller.kind !== 'backend' || controller.cancelled
          || controller.controllerOccurrenceId !== opts.controllerOccurrenceId) return [];
        return (readPermissionStore()?.listOutstandingRequests?.() ?? []).filter((request) => {
          const target = readExecutionRunParentSessionPermissionResponseTarget(request.responseTarget)
            ?? readRunScopedExecutionPermissionRequestIdentity(request.requestId);
          return target !== null && target.runId === opts.runId && target.controllerOccurrenceId === controller.controllerOccurrenceId;
        }).map(request => ({ requestId: request.requestId, createdAt: request.createdAt,
          ...(isAgentStructuredQuestionRequest(request) ? { question: true as const } : {}),
          ...(isExecutionRunWaitQuestion(request.requestId, request) ? { holdsBoundedRun: true as const } : {}),
          ...(request.nativeChoices === undefined ? {} : { nativeChoices: request.nativeChoices }) }));
      } },
    }) as ExecutionRunHostRuntime;
  }

  /**
   * ONE resume backend factory (LC-F2): every recreation path rehydrates the run's immutable launch
   * record so the recreated backend re-applies the SAME model, config overrides, connected-service
   * selection, and admitted start intent (daemon re-materializes the selection, fail-closed) instead
   * of falling back to a bare backend on ambient/native auth. Keeps resume symmetric with start.
   */
  private createResumeExecutionRunRuntime(opts: Readonly<{
    functionTools?: ExecutionRunRuntimeCreateOptions['functionTools'];
    backgroundTaskDirect?: ExecutionRunRuntimeCreateOptions['backgroundTaskDirect'];
    start?: ExecutionRunBackendStartContext;
    providerLaunch?: ExecutionRunProviderLaunchServices;
    projectLaunchContext?: ExecutionRunRuntimeCreateOptions['projectLaunchContext'];
    resolveAccountSettingsSnapshot?: ExecutionRunRuntimeCreateOptions['resolveAccountSettingsSnapshot'];
    startEnvironment?: RunStartEnvironmentV1;
    runId?: string;
    controllerOccurrenceId?: string;
    backendId: string;
    backendTarget?: BackendTargetRefV1;
    permissionMode: string;
    causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
    modelId?: string;
    modelSelection?: PersonalSessionModelRef;
    teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
    connectedServices?: ExecutionRunRuntimeCreateOptions['connectedServices'];
    modelSelectionSource?: ResolvedExecutionRunChildSelection['modelSelectionSource'];
    accountSettings?: Readonly<Record<string, unknown>> | null;
    engineRegistry?: ResolvedCliEngineRegistry;
    onConnectedServicesSelection?: (selection: ExecutionRunConnectedServicesSelectionReport) => void | Promise<void>;
    onConnectedServicesRegistration?: (registration: ExecutionRunConnectedServicesLaunchV1) => void | Promise<void>;
  }>): ExecutionRunHostRuntime {
    const run = opts.runId ? this.runs.get(opts.runId) ?? null : null;
    const resumeOptions = resolveExecutionRunResumeBackendOptions({ run });
    // The Voice manager supplies the admitted selection for this runtime's role.
    const selection = run?.intent === 'voice_agent' ? opts : resumeOptions;
    const modelId = opts.modelId ?? selection.modelId;
    const { modelSelection, teamCredentialModel, connectedServices } = selection;
    const environment = opts.startEnvironment;
    const requiredName = run?.launch?.startEnvironment?.names.find(name =>
      !environment || !Object.hasOwn(environment.values, name));
    if (requiredName) {
      const failure = refuseSavedSecret(requiredName, 'unavailable');
      throw Object.assign(createExecutionRunCodedError(failure.errorCode, failure.error), { details: failure.details });
    }
    const observeProjectPlacement = <T extends ExecutionRunProjectLaunchContext>(captured: T): T => {
      const prepareNativeOperation = captured.prepareNativeOperation;
      return prepareNativeOperation && run ? {
        ...captured,
        prepareNativeOperation: async (...input: Parameters<typeof prepareNativeOperation>) => {
          const native = await prepareNativeOperation(...input);
          const current = this.runs.get(run.runId);
          if (current) {
            const accountId = readExecutionRunScmRequesterAccountId(current) ?? undefined;
            const executionAuthorization = captured.ingress?.callerInputAuthorization;
            const scmComparisonOperations = native?.memberIdentity
              ? runWithScmAccountScope(accountId, () => createMemberScmComparisonOperations({ native,
                signal: native.signal }), executionAuthorization)
              : undefined;
            this.runs.set(run.runId, { ...current, scmComparisonOperations, executionAuthorization });
          }
          return native;
        },
      } : captured;
    };
    const createRuntime = (
      projectLaunchContext: ExecutionRunProjectLaunchContext | undefined,
      resolveAccountSettingsSnapshot: ExecutionRunRuntimeCreateOptions['resolveAccountSettingsSnapshot'],
    ) => this.createExecutionRunRuntime({
      ...(opts.functionTools ? { functionTools: opts.functionTools } : {}),
      resolveAccountSettingsSnapshot,
      ...(run ? { callId: run.callId, sidechainId: run.sidechainId } : {}),
      ...(projectLaunchContext ? { projectLaunchContext: observeProjectPlacement(projectLaunchContext) } : {}),
      ...(resumeOptions.projectContext ? { projectContext: resumeOptions.projectContext } : {}),
      ...(opts.runId ? { runId: opts.runId } : {}),
      ...(opts.controllerOccurrenceId ? { controllerOccurrenceId: opts.controllerOccurrenceId } : {}),
      backendId: opts.backendId,
      ...(opts.backendTarget ? { backendTarget: opts.backendTarget } : {}),
      permissionMode: opts.permissionMode,
      workspaceWrites: resumeOptions.workspaceWrites,
      nativeSandbox: resumeOptions.nativeSandbox,
      modelSelectionSource: opts.modelSelectionSource ?? resumeOptions.modelSelectionSource,
      ...(opts.backgroundTaskDirect ? { backgroundTaskDirect: opts.backgroundTaskDirect } : {}),
      ...(opts.providerLaunch ? { providerLaunch: opts.providerLaunch } : {}),
      ...(opts.causalPermissionAuthority
        ? { causalPermissionAuthority: opts.causalPermissionAuthority }
        : {}),
      accountSettings: opts.accountSettings ?? null,
      ...(opts.engineRegistry ? { engineRegistry: opts.engineRegistry } : {}),
      ...(opts.onConnectedServicesSelection ? { onConnectedServicesSelection: opts.onConnectedServicesSelection } : {}),
      ...(opts.onConnectedServicesRegistration ? { onConnectedServicesRegistration: opts.onConnectedServicesRegistration } : {}),
      ...(modelId !== undefined ? { modelId } : {}),
      ...(modelSelection ? { modelSelection } : {}),
      ...(resumeOptions.runnerAgentTarget ? { runnerAgentTarget: resumeOptions.runnerAgentTarget } : {}),
      ...(teamCredentialModel ? { teamCredentialModel } : {}),
      ...(resumeOptions.sessionConfigOptionOverrides
        ? { sessionConfigOptionOverrides: resumeOptions.sessionConfigOptionOverrides }
        : {}),
      ...(resumeOptions.secretReferenceOverlay
        ? { secretReferenceOverlay: resumeOptions.secretReferenceOverlay }
        : {}),
      ...(connectedServices !== undefined ? { connectedServices } : {}),
      ...(environment ? { secretReferenceEnvironment: environment.values, broughtPreset: environment.launchProfile } : {}),
      start: { ...resumeOptions.start, ...opts.start, reopeningRetainedRun: true },
    });
    const launch = opts.projectLaunchContext;
    const resolveAccountSettingsSnapshot = opts.resolveAccountSettingsSnapshot;
    const authorization = readRunRequesterAuthorization(launch?.ingress);
    const continued = authorization && readRestrictedReviewTurnBindingV1(authorization.binding);
    if (continued && run && continued.target.sessionId === run.sessionId && authorization
      && authorization.binding.accountId === resolveExecutionRunRequesterAccountId(run, this.runtimeAccountId)
      && readScopedRunSignIns(authorization)) {
      return createRuntime(bindRetainedRunProjectLaunch(launch, authorization), resolveAccountSettingsSnapshot);
    }
    const runAccountId = run?.sessionId === null ? resolveExecutionRunRequesterAccountId(run, this.runtimeAccountId) : undefined;
    if (!runAccountId || runAccountId === this.runtimeAccountId) return createRuntime(launch, resolveAccountSettingsSnapshot);

    // Cold detached recovery has the same requester custody requirement as Start.
    const capture = resolveAccountSettingsSnapshot?.captureForDetachedRun;
    if (authorization && (authorization.binding.plainRestrictedReviewFollowUp || authorization.binding.restrictedRunResume) && authorization.binding.accountId === runAccountId
      && readScopedRunSignIns(authorization)) {
      return createRuntime(bindRetainedRunProjectLaunch(launch, authorization), resolveAccountSettingsSnapshot);
    }
    const requester = readRequesterAccountActionContext(authorization);
    // A claimed Workflow lends its own requester for as long as it holds the Run, as it does at Start.
    const workflow = readClaimedWorkflowBootstrap(launch?.ingress, run?.originWorkflowRunId) ?? launch?.ingress?.requesterSessionBootstrap;
    if (!requester && workflow?.attribution.accountId === runAccountId) {
      return createRuntime(launch, resolveAccountSettingsSnapshot);
    }
    if (!capture || requester?.authorization.binding.accountId !== runAccountId) {
      throw createExecutionRunCodedError('provider_authorization_changed', 'requester_not_current');
    }
    return createLazyExecutionRunHostRuntime({
      ownsDetachedAgentProcesses: true,
      resolveRuntime: async signal => {
        const retained = await capture(signal);
        try {
          if (retained.authorization?.binding.accountId !== runAccountId) {
            throw createExecutionRunCodedError('provider_authorization_changed', 'requester_not_current');
          }
          const project = bindRetainedRunProjectLaunch(launch, retained.authorization);
          const forRunLifetime = project?.forRunLifetime;
          const runtime = createRuntime(project && forRunLifetime ? {
            ...project,
            forRunLifetime: lifetime => observeProjectPlacement(forRunLifetime(lifetime)),
          } : project, retained.read);
          return withExecutionRunHostRuntimeCleanup(runtime, retained.release);
        } catch (error) {
          try {
            await retained.release();
          } catch {
            logger.warnLocalFile('[EXECUTION RUN] Retained requester cleanup failed after resume refusal', { runId: opts.runId });
          }
          throw error;
        }
      },
    });
  }

  private bindExecutionRunRuntimeSnapshot(
    resolution: Readonly<{
      engineRegistry?: ResolvedCliEngineRegistry;
      release?: () => Promise<void>;
      releaseAccountSnapshot?: () => Promise<void>;
      providerLaunch?: ExecutionRunProviderLaunchServices;
    }>,
    createRuntime: (opts: ExecutionRunRuntimeCreateOptions) => ExecutionRunHostRuntime = (
      opts,
    ) => this.createExecutionRunRuntime(opts),
  ): Readonly<{
    createRuntime: (opts: ExecutionRunRuntimeCreateOptions) => ExecutionRunHostRuntime;
    releaseOwner: () => Promise<void>;
  }> {
    const { engineRegistry, releaseAccountSnapshot } = resolution;
    // A live-catalog borrow cannot construct a replacement, even when this
    // Start owns an admitted requester snapshot.
    const createBoundRuntime = !engineRegistry && this.resolveExecutionRunProfileCatalogOption
      ? () => { throw executionRunContributionSnapshotUnavailable(); }
      : createRuntime;
    if (!engineRegistry && !releaseAccountSnapshot) {
      return {
        createRuntime: createBoundRuntime,
        releaseOwner: async () => {},
      };
    }

    const releaseCatalog = engineRegistry ? resolution.release : undefined;
    const snapshotLease = createExecutionRunSnapshotLease(releaseAccountSnapshot ? async () => {
      try { await releaseAccountSnapshot(); }
      finally { await releaseCatalog?.(); }
    } : releaseCatalog);
    return {
      createRuntime: (opts) => {
        const releaseRuntime = snapshotLease.retain();
        try {
          const runtime = createBoundRuntime({
            ...opts,
            ...(engineRegistry ? { engineRegistry,
              ...(resolution.providerLaunch ? { providerLaunch: resolution.providerLaunch } : {}) } : {}),
          });
          return withExecutionRunHostRuntimeCleanup(runtime, releaseRuntime);
        } catch (error) {
          void releaseRuntime();
          throw error;
        }
      },
      releaseOwner: snapshotLease.releaseOwner,
    };
  }

  get(runId: string): ExecutionRunState | null {
    return this.runs.get(runId) ?? null;
  }

  async getForRequest(
    runId: string,
    scopeSessionId: string | null,
    requester: ExecutionRunState['requesterWorkAttributionV1'],
    options: Parameters<ExecutionRunHostBridgeContract['getForRequest']>[3],
  ): Promise<ExecutionRunState | null> {
    if (options.refreshRetained || !this.runs.has(runId)) await this.recoverRetainedRun(runId);
    const run = this.runs.get(runId);
    if (!run || !this.isRunInRequestScope(run, scopeSessionId, requester)) return null;
    const accountId = options.protectedObservationAccountId;
    if (accountId !== undefined && !isExecutionRunInRequesterAccountScope(run, accountId ?? undefined)) return null;
    if (!this.matchesScopedWorkProof(run, options.scopedWorkProof)) {
      throw createActionExecuteFailureError(createRunSignInRequiredFailure());
    }
    return run;
  }

  private matchesScopedWorkProof(run: ExecutionRunState, proof: DetachedWorkProof | null | undefined,
    checkedKeys?: Map<string, boolean>): boolean {
    const key = run.guestWorkKey;
    if (!key || proof === undefined) return true;
    return matchesScopedWorkProof(key, proof, checkedKeys);
  }

  readAdmittedDetachedTranscript(
    run: ExecutionRunState,
    requester: ExecutionRunState['requesterWorkAttributionV1'],
    beforeSeq?: number,
  ) {
    if (run.sessionId !== null || !isExecutionRunInRequesterAccountScope(run, requester?.accountId)) {
      return Promise.resolve(undefined);
    }
    return readRetainedExecutionRunTranscript(run.runId, beforeSeq);
  }

  async deleteForRequest(
    runId: string, requester: ExecutionRunState['requesterWorkAttributionV1'], scopedWorkProof: DetachedWorkProof | null | undefined,
  ): Promise<ExecutionRunHistoryDeleteResult> {
    const run = await this.getForRequest(runId, null, requester, { scopedWorkProof });
    if (!run) return { ok: false, errorCode: 'session_absent', error: 'Session not found or not owned by user' };
    if (run.status === 'running') return { ok: false, errorCode: 'session_active', error: 'Session is active' };
    // Join existing terminal/checkpoint writes before removing their retained
    // destination. Deletion never stops or opens the provider conversation.
    const controller = this.controllers.get(runId);
    await controller?.terminalPromise;
    await controller?.terminalMarkerWritePromise?.catch(() => {});
    await this.terminalMarkerWritePromises.get(runId)?.catch(() => {});
    await this.markerWriteChains.get(runId);
    await deleteRetainedExecutionRunHistory(runId);
    this.removeRunProjection(runId);
    return { success: true };
  }

  private removeRunProjection(runId: string): void {
    this.runs.delete(runId);
    this.detachedTranscriptPublishers.delete(runId);
    this.runTranscriptSecrets.delete(runId);
    this.runTranscriptTargets.delete(runId);
    this.terminalMarkerWritePromises.delete(runId);
    this.emitPublicStateUpdated(runId);
  }

  private isRunInRequestScope(run: ExecutionRunState, scopeSessionId: string | null, requester: ExecutionRunState['requesterWorkAttributionV1']): boolean {
    return run.sessionId === scopeSessionId && (run.sessionId !== null
      || isExecutionRunInRequesterAccountScope(run, requester?.accountId, this.runtimeAccountId));
  }

  /** Lets a Session request refuse a Run attached elsewhere without revealing detached Run existence. */
  hasAttachedRun(runId: string): boolean {
    const run = this.runs.get(runId);
    return Boolean(run && run.sessionId !== null);
  }

  readHelpersOut(sessionId: string, requestLocalId?: string, sourceInputId?: string): SessionTurnHelpersOutV1 | undefined {
    let hasOtherRequest = false;
    const consider = (starter: ReturnType<typeof readRetainedExecutionRunStarter>): SessionTurnHelpersOutV1 | undefined => {
      const candidate = starter?.requestLocalId;
      if (!candidate) return undefined;
      if (requestLocalId !== undefined && candidate === requestLocalId) return 'this_request';
      hasOtherRequest = true;
      return undefined;
    };
    for (const run of this.runs.values()) {
      if (run.sessionId !== sessionId || run.originWorkflowRunId || run.parentRunId || run.personStarterAccountId) continue;
      if (!isExecutionRunActive({ status: run.status, runClass: run.runClass })) continue;
      const controller = this.controllers.get(run.runId);
      const projected = { ...run, inputTurns: this.projectInputTurns(run, controller) };
      const turnInFlight = readExecutionRunTurnInFlight(projected, controller ?? null,
        controller?.kind === 'voice_agent' ? this.voiceAgentManager.isTurnInFlight(controller.voiceAgentId) : undefined);
      if (!isExecutionRunActive({ status: run.status, runClass: run.runClass, turnInFlight })
        && !isExecutionRunWaitingForUsageLimit(run, controller)
        && !this.readRunAttention(run, controller)
        && !this.waitsForProjectSetupAnswer(run, controller ?? null)) continue;
      if (consider(readRetainedExecutionRunStarter(run)) === 'this_request') return 'this_request';
    }
    for (const input of this.workerUpdates.values()) {
      if (input.sessionId !== sessionId || input.parentRunId || !shouldWakeParentForExecutionRunUpdate(input) || input.update.meantFor) continue;
      // The wake that opened this Turn has reached the lead even while its durable acknowledgement is pending.
      if (input.localId === sourceInputId && this.takenWorkerUpdateWakes.has(input.localId)) continue;
      if (consider(readRetainedExecutionRunStarter(this.runs.get(input.update.workerId))) === 'this_request') return 'this_request';
    }
    return hasOtherRequest ? 'other_requests' : undefined;
  }

  countWorkingDirectExecutionRuns(sessionId: string, stoppingRunIds?: ReadonlySet<string>): number {
    let active = 0;
    for (const run of this.runs.values()) {
      // Only the lead's own starts: not a Workflow's, another Run's or a person's.
      if (run.sessionId !== sessionId || run.originWorkflowRunId || run.parentRunId || run.personStarterAccountId
        || stoppingRunIds?.has(run.runId)) continue;
      if (this.isRunWorking(run)) active++;
    }
    return active;
  }

  private isRunWorking(run: ExecutionRunState): boolean {
    if (!isExecutionRunActive({ status: run.status, runClass: run.runClass })) return false;
    const controller = this.controllers.get(run.runId);
    if (isExecutionRunWaitingForUsageLimit(run, controller)) return false;
    const projected = { ...run, inputTurns: this.projectInputTurns(run, controller) };
    const turnInFlight = readExecutionRunTurnInFlight(projected, controller ?? null,
      controller?.kind === 'voice_agent' ? this.voiceAgentManager.isTurnInFlight(controller.voiceAgentId) : undefined);
    return isExecutionRunActive({ status: run.status, runClass: run.runClass, turnInFlight });
  }

  private captureRetainedState(runId: string): ExecutionRunState | null {
    const run = this.runs.get(runId);
    if (!run) return null;
    const controller = this.controllers.get(runId);
    const runtimeId = run.retentionPolicy === 'resumable' ? readBackendResumableRuntimeId(controller ?? null, run.resumeHandle) : null;
    const ownedVendorSessionId = controller?.kind === 'backend' ? controller.backend.readOwnedVendorSessionId?.() : null;
    const projected = { ...run, inputTurns: this.projectInputTurns(run, controller) };
    return {
      ...projected, ...(ownedVendorSessionId ? { ownedVendorSessionId } : {}), attention: this.readRunAttention(run, controller),
      nativeRuntimeActivity: run.status === 'running' && controller?.kind === 'backend'
        && !controller.cancelled && !controller.backend.getRuntimeLifetimeSignal().aborted
        ? controller.nativeRuntimeActivity : undefined,
      turnInFlight: run.status === 'running' ? readExecutionRunTurnInFlight(projected, controller ?? null,
        controller?.kind === 'voice_agent' ? this.voiceAgentManager.isTurnInFlight(controller.voiceAgentId) : undefined) : undefined,
      usageLimitRecovery: run.interruptedInput ? run.usageLimitRecovery : readExecutionRunUsageLimitWait(run, controller),
      ...(runtimeId ? { resumeHandle: { kind: 'provider_session.v1' as const, backendTarget: readBackendTargetRefV2(run.backendTarget), providerSessionId: runtimeId } } : {}),
    };
  }

  /**
   * What the retained record stores: a running one-shot Run carries its finished answer there, with `finishedAtMs`.
   * The marker and the public state don't get it, because their readers take that time as the end of the Run.
   */
  private captureCheckpoint(runId: string): ExecutionRunState | null {
    const run = this.captureRetainedState(runId);
    const controller = this.controllers.get(runId);
    if (run?.status !== 'running' || controller?.kind !== 'backend') return run;
    if (run.turnInFlight && controller.hostWorkPending) this.checkpointedHostWork.add(controller);
    else this.checkpointedHostWork.delete(controller);
    if (!controller.finishedAnswer) return run;
    // Another host of this computer may be the one that finds it, and a finding's place is read from the Run's own folder.
    return { ...run, launch: { ...run.launch, cwd: run.launch?.cwd ?? this.cwd }, ...controller.finishedAnswer.state };
  }

  private readonly retireDetachedRunWaits = (): void => {
    for (const [runId, controller] of this.controllers) {
      const run = this.runs.get(runId);
      if (run?.status === 'running' && run.sessionId === null && run.interruptedInput) {
        cancelExecutionRunController(controller);
      }
    }
  };

  /** Corpus recovery for inventory and consumers that need more than one Run. */
  async restoreRetainedRunWaits(recovery: RetainedRunWaitRecovery, isPidAlive?: (pid: number) => boolean): Promise<void> {
    this.retainedRunWaitRecovery?.signal?.removeEventListener('abort', this.retireDetachedRunWaits);
    this.retainedRunWaitRecovery = recovery;
    recovery.signal?.addEventListener('abort', this.retireDetachedRunWaits, { once: true });
    await this.recoverRetainedRuns(isPidAlive);
  }

  async waitForRetainedRunRecovery(): Promise<void> {
    await this.retainedRunRecovery;
  }

  async recoverRetainedRuns(isPidAlive?: (pid: number) => boolean): Promise<void> {
    if (!this.retainedRunRecovery) {
      this.retainedRunRecovery = (async () => {
        const records = await reconcileRetainedExecutionRunRecords({
          nowMs: this.getNowMs(), isPidAlive,
          onReconciled: (record, restingWithoutHost) => this.mergeRetainedRun(record, restingWithoutHost),
          onRestingWithoutHost: record => {
            if (!record.state.originWorkflowRunId) this.restoreRetainedRunWait(record);
          },
        });
        if (!this.sessionInteractionHost) return;
        const hostSessionId = this.sessionInteractionHost.session.sessionId;
        for (const { state, startedSessions } of records) {
          if (state.sessionId !== hostSessionId || !startedSessions || !isInstalledAccountExecutionRun({
            run: state, installedAccountId: this.runtimeAccountId,
          })) continue;
          for (const child of startedSessions) this.startedSessionReturns.add(state.runId, child);
        }
        const affected = new Set<string>();
        for (const request of this.getPermissionRequestStore?.()?.listOutstandingRequests?.() ?? []) {
          const identity = readRunScopedExecutionPermissionRequestIdentity(request.requestId);
          if (identity) affected.add(identity.runId);
        }
        await Promise.all(records.filter(({ state }) => affected.has(state.runId))
          .map(({ state }) => this.settleRecoveredRunRequests(state)));
      })().finally(() => { this.retainedRunRecovery = null; });
    }
    await this.retainedRunRecovery;
  }

  private async recoverRetainedRun(runId: string): Promise<'resting' | 'absent' | 'other'> {
    if (this.controllers.has(runId)) return 'other';
    if (this.restoredRunWaits.has(runId)) return 'resting';
    let restingWithoutHost = false;
    const record = await reconcileRetainedExecutionRunRecord(runId, {
      nowMs: this.getNowMs(), onReconciled: (record, recoveredRestingRun) => {
        restingWithoutHost = recoveredRestingRun === true;
        this.mergeRetainedRun(record, recoveredRestingRun);
      },
      onRestingWithoutHost: record => {
        if (!record.state.originWorkflowRunId) this.restoreRetainedRunWait(record);
      },
    });
    if (record === 'unavailable') {
      if (!this.controllers.has(runId)) {
        this.runs.delete(runId);
        this.detachedTranscriptPublishers.delete(runId);
      }
    } else if (record) {
      await this.settleRecoveredRunRequests(record.state);
    }
    if (restingWithoutHost && !this.controllers.has(runId)) return 'resting';
    // Another Session's live Run stays with its own host, so this Session has no such Run.
    const session = this.sessionInteractionHost?.session;
    return record === null || record !== 'unavailable' && session && record.state.sessionId !== session.sessionId ? 'absent' : 'other';
  }

  async restoreWorkflowRunWait(input: Readonly<{
    runId: string; workflowRunId: string; accountId: string; localInputId: string; canSend: () => boolean;
    permissionRequestStore?: ExecutionRunPermissionRequestStore;
  }>): Promise<((signal?: AbortSignal, onAttention?: (waiting: boolean) => Promise<void>) => Promise<void>) | undefined> {
    await reconcileRetainedExecutionRunRecord(input.runId, {
      nowMs: this.getNowMs(),
      onReconciled: (record, resting) => this.mergeRetainedRun(record, resting),
      onRestingWithoutHost: record => {
        const run = record.state;
        if (run.originWorkflowRunId === input.workflowRunId && run.sessionId === null
          && (record.requesterWorkAttributionV1?.accountId ?? run.admittedAccountId ?? this.runtimeAccountId) === input.accountId
          && run.inputTurns?.current?.inputIds.includes(input.localInputId)) {
          this.restoreRetainedRunWait(record, input.canSend, input.permissionRequestStore);
        }
      },
    });
    const run = this.runs.get(input.runId);
    if (!this.restoredRunWaits.has(input.runId) || run?.originWorkflowRunId !== input.workflowRunId
      || (run.requesterWorkAttributionV1?.accountId ?? run.admittedAccountId ?? this.runtimeAccountId) !== input.accountId
      || !run.inputTurns?.current?.inputIds.includes(input.localInputId)) return;
    return async (signal, onAttention) => {
      await this.waitForInputTurn(input.runId, input.localInputId, signal, onAttention);
    };
  }

  private restoreRetainedRunWait(
    record: RetainedExecutionRunRecord,
    canSend?: () => boolean,
    permissionRequestStore?: ExecutionRunPermissionRequestStore,
  ): void {
    const recovery = this.retainedRunWaitRecovery;
    const { runId, sessionId, interruptedInput } = record.state;
    const run = this.runs.get(runId);
    if (!recovery || recovery.signal?.aborted || !interruptedInput || !run || this.disposePromise || this.restoredRunWaits.has(runId)
      || sessionId !== (this.sessionInteractionHost?.session.sessionId ?? null)) return;
    const lifetime = new AbortController();
    const restored = { lifetime, permissionRequestStore };
    this.restoredRunWaits.set(runId, restored);
    const signal = recovery.signal ? AbortSignal.any([lifetime.signal, recovery.signal]) : lifetime.signal;
    const isCurrent = () => !signal.aborted && this.runs.get(runId)?.interruptedInput?.continuationInputId === interruptedInput.continuationInputId;
    void (async () => {
      if (!run.requesterWorkAttributionV1 && (run.admittedAccountId ?? run.personStarterAccountId)
        && resolveExecutionRunLaunchAuthority({ run, installedAccountId: this.runtimeAccountId }) === 'requester') {
        const { interruptedInput: _released, usageLimitRecovery: _waitDisplay, ...released } = run;
        this.runs.set(runId, released);
        const error = createExecutionRunCodedError('provider_authorization_changed', 'requester_not_current');
        try {
          await this.endFailedRun(released, projectExecutionRunError(error, { runId }));
        } finally {
          await recovery.cancel(runId).catch(() => {
            logger.warnLocalFile('[EXECUTION RUN] Could not cancel retained limit wait', { runId });
          });
        }
        return;
      }
      const resumed = await recovery.wait(record, signal);
      if (!isCurrent()) return;
      const waiting = this.runs.get(runId)!;
      if (resumed.status !== 'resumed') {
        if (resumed.status === 'cancelled' && resumed.reason === 'reconnect_required') {
          const error = createExecutionRunCodedError('connected_service_credential_reconnect_required', 'Reconnect the selected account to continue');
          await this.endFailedRun(waiting, projectExecutionRunError(error, { runId }));
        } else {
          const interrupted = projectInterruptedExecutionRun(waiting, this.getNowMs());
          await this.finishRun(runId, interrupted, { output: interrupted.latestToolResult, isError: true });
        }
        return;
      }
      let projectLaunchContext: ExecutionRunProjectLaunchContext | null | undefined;
      if (sessionId === null && recovery.resolveProjectLaunchContext
        && isInstalledAccountExecutionRun({ run: waiting, installedAccountId: this.runtimeAccountId })) {
        projectLaunchContext = await recovery.resolveProjectLaunchContext(record, signal);
        if (!isCurrent()) return;
      }
      const current = this.runs.get(runId)!;
      const { interruptedInput: _released, usageLimitRecovery: _waitDisplay, ...released } = current;
      this.runs.set(runId, released);
      await this.enqueueMarkerWrite(runId, () => retainExecutionRunState(released));
      if (signal.aborted || this.runs.get(runId) !== released) return;
      if (canSend && !canSend()) {
        await this.stopWithIntent(runId, 'explicit_stop', released);
        return;
      }
      if (projectLaunchContext === null) throw createExecutionRunCodedError('provider_authorization_changed', 'requester_not_current');
      const resume = interruptedInput.reachedAgent && Boolean(released.resumeHandle);
      const result = await this.takeTurn(runId, {
        message: resume ? resumed.input : interruptedInput.text,
        localInputId: interruptedInput.continuationInputId,
        ...(released.inputTurns?.current?.inputIds ? { interruptedInputIds: released.inputTurns.current.inputIds } : {}),
        continuationAfterRestart: resume ? 'resume' : 'restart_input',
        admittedRun: released, resume: true, requestedBy: 'not_named', signal,
        causalPermissionAuthority: released.launch?.workPermissionAuthority,
        ...(restored.permissionRequestStore ? { permissionRequestStore: restored.permissionRequestStore } : {}),
        ...(projectLaunchContext ? { projectLaunchContext } : {}),
      });
      if (!result.ok && !signal.aborted && this.runs.get(runId)?.status === 'running') {
        await this.finishRun(runId, { status: 'failed', finishedAtMs: this.getNowMs(),
          error: { code: result.errorCode, message: result.error, ...(result.failureCause ? { failureCause: result.failureCause } : {}) },
        }, { output: result.error, isError: true });
      }
    })().catch(async cause => {
      const current = this.runs.get(runId);
      if (!signal.aborted && current?.status === 'running') {
        await this.endFailedRun(current, projectExecutionRunError(cause, { runId }));
      }
    }).finally(() => {
      this.restoredRunWaits.delete(runId);
      const controller = this.controllers.get(runId);
      if (controller?.kind === 'backend') controller.wakePendingSessionInput?.();
      for (const waiter of this.runStateChangeWaiters) waiter(runId);
    }).catch(error => logger.warnLocalFile('[EXECUTION RUN] Could not settle retained limit wait', {
      runId, code: projectExecutionRunError(error, { runId }).code,
    }));
  }

  private async settleRecoveredRunRequests(run: ExecutionRunState): Promise<void> {
    if (run.status === 'running' || this.controllers.has(run.runId)
      || run.sessionId !== this.sessionInteractionHost?.session.sessionId) return;
    await this.settleRunRequests(run, undefined);
  }

  private mergeRetainedRun(record: RetainedExecutionRunRecord, restingWithoutHost?: true): void {
    const runId = record.state.runId;
    if (this.controllers.has(runId) || this.restoredRunWaits.has(runId)) return;
    // A live foreign owner may have resumed a previously recovered terminal Run.
    if (record.state.status === 'running' && !restingWithoutHost) {
      if (record.ownerPid !== process.pid) {
        this.runs.delete(runId);
        this.detachedTranscriptPublishers.delete(runId);
      }
      return;
    }
    // The record carries no setup operation and no usage; a Run that waited for Project setup stays listed after it ends,
    // and the Workflow step that waited for a Run reads what it used.
    const known = this.runs.get(runId);
    const { projectSetup, workflowUsage } = known ?? {};
    const broughtStartContent = record.ownerPid === process.pid ? known?.broughtStartContent : undefined;
    const reviewAdmission = record.ownerPid === process.pid && known ? keptReviewAdmission(known) : undefined;
    // Refreshing this host's own terminal occurrence keeps its live Task handoff.
    const liveSettlement = record.state.terminalOccurrenceId
      && record.state.terminalOccurrenceId === known?.terminalOccurrenceId ? known.settleSavedTask : undefined;
    const settleSavedTask = liveSettlement ?? this.restoreSavedTaskSettlement?.(record.state);
    this.runs.set(runId, { ...record.state, ...(projectSetup ? { projectSetup } : {}), ...(workflowUsage ? { workflowUsage } : {}),
      ...(broughtStartContent ? { broughtStartContent, startContentOmissions: known?.startContentOmissions } : {}),
      ...(reviewAdmission ? { executionAuthorization: reviewAdmission } : {}),
      ...(settleSavedTask ? { settleSavedTask } : {}),
      ...(record.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: record.requesterWorkAttributionV1 } : {}),
      ...(record.state.sessionId === null && record.executionAuthorizationToken
        ? { retainedExecutionAuthorizationToken: record.executionAuthorizationToken } : {}),
      ...(record.guestWorkKey ? { guestWorkKey: record.guestWorkKey } : {}),
    });
    if (!known || known.status === 'running') this.settleLostReviewRound(this.runs.get(runId)!);
  }

  /**
   * A Review that settles its own round had nobody left to do so when its host was lost. Only the
   * installed Account's own work is written here; another requester's access ended with that host.
   */
  private settleLostReviewRound(run: ExecutionRunState): void {
    if (!run.terminalOccurrenceId?.startsWith(EXECUTION_RUN_HOST_LOSS_OCCURRENCE_PREFIX) || run.installedReviewCustody === 'refused'
      || !isInstalledAccountExecutionRun({ run, installedAccountId: this.runtimeAccountId })) return;
    const { reviewComments } = this;
    if (!reviewComments) return;
    void (hasUnstoredReviewFindings(run) && writesOwnReviewResult(run, this.runtimeAccountId)
      ? this.storeLostReviewFindings(run, reviewComments) : reviewComments.settleRound(run)).catch(() => {
      logger.warn('[ExecutionRun] The Review record of a lost Run could not be stored', { runId: run.runId });
    });
  }

  /** The reviewer had answered: its findings and its round are written now, as its own host would have done. */
  private async storeLostReviewFindings(run: ExecutionRunState, reviewComments: ReviewRunCommentService): Promise<void> {
    const { materialization, structuredMeta, toolResult } = await runWithScmExecutionRunAccountScope(run, () => materializeReviewFindings({
      run, toolResult: { output: run.latestToolResult }, structuredMeta: run.structuredMeta, expectFindings: true, reviewComments }));
    const error = readReviewFindingsMaterializationError(materialization);
    const stored: ExecutionRunState = { ...run, structuredMeta, latestToolResult: toolResult.output, ...(error ? { status: 'failed', error } : {}) };
    // While Home can't be reached this throws, and the next start of a host tries again.
    await reviewComments.settleRound(stored);
    if (this.controllers.has(run.runId) || this.runs.get(run.runId)?.terminalOccurrenceId !== run.terminalOccurrenceId) return;
    this.runs.set(run.runId, stored);
    this.emitPublicStateUpdated(run.runId);
  }

  getRunningCount(): number {
    let count = 0;
    for (const run of this.runs.values()) {
      if (run.status === 'running') count += 1;
    }
    return count;
  }

  getStructuredMeta(runId: string): { kind: string; payload: unknown } | null {
    const run = this.runs.get(runId);
    if (!run) return null;
    return run.structuredMeta ?? null;
  }

  async projectReviewFindings(run: ExecutionRunState): Promise<import('@happier-dev/protocol/messages/structured/reviewFindingsV2').ReviewFindingsV2 | null> {
    const original = readRetainedReviewFindings(run);
    if (!original) return null;
    if (run.intent === 'review') await this.recoverRetainedRuns();
    return readEffectiveReviewFindings(run, this.runs, original);
  }

  getLatestToolResult(runId: string): unknown | null {
    return this.runs.get(runId)?.latestToolResult ?? null;
  }

  private readonly sessionReplyWaits = new Set<{ sessionId: string; turnId: string; stop: () => void }>();

  observeSessionReplyWait(sessionId: string, turnId: string, stop: () => void): () => void {
    const wait = { sessionId, turnId, stop };
    this.sessionReplyWaits.add(wait);
    return () => { this.sessionReplyWaits.delete(wait); };
  }

  stopSessionReplyWaits(sessionId: string, turnId: string): void {
    for (const wait of this.sessionReplyWaits) {
      if (wait.sessionId === sessionId && wait.turnId === turnId) wait.stop();
    }
  }

  observeRunWait(runId: string, starter: StartedByV1 | undefined): () => void {
    const wait = { starter };
    const active = this.activeRunWaits.get(runId) ?? new Set<typeof wait>();
    active.add(wait);
    this.activeRunWaits.set(runId, active);
    return () => {
      active.delete(wait);
      if (active.size === 0 && this.activeRunWaits.get(runId) === active) this.activeRunWaits.delete(runId);
    };
  }

  captureExclusivelyWaitedRuns(stopped: StartedByV1): () => ReadonlySet<string> | undefined {
    const { requestLocalId } = stopped;
    if (requestLocalId === undefined) return () => undefined;
    const matchesTurn = (starter: StartedByV1 | undefined) => {
      if (!starter || starter.requestLocalId !== requestLocalId) return false;
      if (stopped.kind === 'execution_run') return starter.kind === 'execution_run' && starter.runId === stopped.runId;
      return starter.kind === 'session' && starter.sessionId === stopped.sessionId;
    };
    const stoodDown: Array<Pick<ExecutionRunState, 'runId' | 'terminalOccurrenceId'>> = [];
    for (const [runId, waits] of this.activeRunWaits) {
      const run = this.runs.get(runId);
      if (run?.status === 'running' && matchesTurn(readRetainedExecutionRunStarter(run))
        && [...waits].every(wait => matchesTurn(wait.starter))) {
        // Startup can refresh the state and attach a controller before this Run has finished once.
        stoodDown.push({ runId, terminalOccurrenceId: run.terminalOccurrenceId });
      }
    }
    return () => {
      let stoppingRunIds: Set<string> | undefined;
      for (const { runId, terminalOccurrenceId } of stoodDown) {
        const run = this.runs.get(runId);
        const waits = this.activeRunWaits.get(runId);
        if (run?.status !== 'running' || run.terminalOccurrenceId !== terminalOccurrenceId
          || (waits && [...waits].some(wait => !matchesTurn(wait.starter)))) continue;
        (stoppingRunIds ??= new Set()).add(runId);
        void this.stopWithIntent(runId, 'explicit_stop', run).then(result => {
          if (!result.ok) logger.warn('[EXECUTION RUN] Could not stop the waited-for Run', { runId });
        }).catch(() => logger.warn('[EXECUTION RUN] Could not stop the waited-for Run', { runId }));
      }
      return stoppingRunIds;
    };
  }

  private captureCurrentRunWaits(runId: string, turnId?: string): (() => void) | undefined {
    const controller = this.controllers.get(runId);
    const witness = controller?.kind === 'backend' ? controller.backend.readActiveTurnAdmissionWitness?.() : null;
    if (!witness || (turnId !== undefined && witness.turnId !== turnId)) return undefined;
    const source = readTurnSourceInput(witness);
    const requestLocalId = source.requestLocalId ?? source.sourceInputId;
    if (requestLocalId === undefined) return undefined;
    return this.captureExclusivelyWaitedRuns({ kind: 'execution_run', runId, requestLocalId });
  }

  async waitForTerminal(
    runId: string,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<void> {
    const localController = this.controllers.get(runId);
    // An admitted local occurrence already owns terminal publication. Unrelated
    // retained-state discovery cannot supply or withdraw that settlement.
    if (!localController && !this.runs.has(runId)) await this.recoverRetainedRun(runId);
    while (this.runs.get(runId)?.status === 'running') {
      const wait = this.waitForRunStateChange(runId, options?.signal);
      // Close the lost-wakeup window between reading state and registering.
      if (this.runs.get(runId)?.status !== 'running') this.emitPublicStateUpdated(runId);
      await wait;
    }
    const ctrl = localController ?? this.controllers.get(runId);
    if (ctrl) {
      await awaitExecutionRunObservation(ctrl.terminalPromise, options?.signal);
      await awaitExecutionRunObservation(
        ctrl.terminalMarkerWritePromise?.catch(() => {}) ?? Promise.resolve(),
        options?.signal,
      );
      await awaitExecutionRunObservation(
        this.terminalMarkerWritePromises.get(runId)?.catch(() => {}) ?? Promise.resolve(),
        options?.signal,
      );
      return;
    }
    await awaitExecutionRunObservation(
      this.terminalMarkerWritePromises.get(runId)?.catch(() => {}) ?? Promise.resolve(),
      options?.signal,
    );
    // If there's no controller, the run is either unknown or already terminal.
    return;
  }

  async waitForOutput(runId: string, observation: ExecutionRunOutputObservation, signal?: AbortSignal): Promise<void> {
    if (!this.runs.has(runId)) await this.recoverRetainedRun(runId);
    const settled = (): boolean => {
      const run = this.runs.get(runId);
      if (!run || run.status !== 'running') return true;
      return !isActionCompletionRunObservationPendingV1(readActionCompletionRunObservationV1({
        run, structuredMeta: run.structuredMeta, latestToolResult: run.latestToolResult,
      }, observation));
    };
    while (!settled()) {
      const waiting = this.waitForRunStateChange(runId, signal);
      if (settled()) this.emitPublicStateUpdated(runId);
      await waiting;
    }
    const controller = this.controllers.get(runId);
    if (controller?.kind === 'backend') await awaitExecutionRunObservation(controller.pendingHostBarrier ?? Promise.resolve(), signal);
    if (this.runs.get(runId)?.status !== 'running') await this.waitForTerminal(runId, { signal });
  }

  rebindWorkflowInputPermissionRequestStore(runId: string, params: Readonly<{
    workflowRunId: string;
    localInputId: string;
    store: ExecutionRunPermissionRequestStore;
    canSend?: () => boolean;
  }>): boolean | Promise<boolean> {
    const run = this.runs.get(runId);
    if (!run || run.sessionId !== null) return false;
    const controller = this.controllers.get(runId);
    const turns = this.projectInputTurns(run, controller);
    // A settled result remains an observation; it cannot retarget a successor input.
    if (run.status !== 'running' || [turns?.current, turns?.last]
      .some(turn => turn?.inputIds.includes(params.localInputId) && turn.state !== 'active')) return true;
    if (!controller) {
      if (!params.canSend || run.originWorkflowRunId !== params.workflowRunId
        || !turns?.current?.inputIds.includes(params.localInputId) || !run.interruptedInput) return false;
      const waiting = this.restoredRunWaits.get(runId);
      if (waiting) {
        if (waiting.permissionRequestStore) return waiting.permissionRequestStore.rebindPersistenceTargetFrom?.(params.store) === true;
        waiting.permissionRequestStore = params.store;
        return true;
      }
      const accountId = run.requesterWorkAttributionV1?.accountId ?? run.admittedAccountId ?? this.runtimeAccountId;
      return accountId !== undefined && this.restoreWorkflowRunWait({
        runId, workflowRunId: params.workflowRunId, accountId, localInputId: params.localInputId,
        canSend: params.canSend, permissionRequestStore: params.store,
      }).then(Boolean);
    }
    if (controller.kind !== 'backend' || controller.cancelled
      || controller.workflowRunId !== params.workflowRunId) return false;
    const binding = controller.currentInputPermissionRequestStore;
    if (!binding) {
      // An approved message can start its turn while no step was there to lend its store.
      const turn = controller.currentInputTurn;
      if (turn?.state !== 'active' || !turn.inputIds.includes(params.localInputId)) return false;
      this.bindDetachedPermissionInput(controller, params.localInputId, params.store, turn.turnId);
      return true;
    }
    if (binding.localInputId !== params.localInputId) return false;
    if (binding.turnId !== undefined) {
      const turn = controller.currentInputTurn;
      if (!turn || turn.turnId !== binding.turnId || !turn.inputIds.includes(params.localInputId)) return false;
    } else if (!controller.initialInputPending) return false;
    return binding.store.rebindPersistenceTargetFrom?.(params.store) === true;
  }

  async waitForInputTurn(
    runId: string,
    localInputId: string,
    signal?: AbortSignal,
    onAttention?: (waiting: boolean) => Promise<void>,
  ): Promise<ExecutionRunInputTurnWaitResult> {
    if (!this.runs.has(runId)) await this.recoverRetainedRun(runId);
    const readLocalTurn = ():
      | Readonly<{ settled: true; observation: ExecutionRunObservedInputTurn | null }>
      | Readonly<{ settled: false; active: boolean }> => {
      const run = this.runs.get(runId);
      if (!run) return { settled: true, observation: null };
      const controller = this.controllers.get(runId);
      // The same projection public state exposes, so a blocking exact wait can
      // never disagree with `getPublic` over one live controller.
      const inputTurns = this.projectInputTurns(run, controller);
      const turn = [inputTurns?.current, inputTurns?.last]
        .find((candidate) => candidate?.inputIds.includes(localInputId));
      if (turn !== undefined && turn.state !== 'active' && inputTurns) {
        return { settled: true, observation: { occurrenceId: inputTurns.occurrenceId, turn } };
      }
      if (run.status !== 'running') return { settled: true, observation: null };
      // A live exact-turn result can only be observed from the current backend
      // controller. A running marker/state without that process-local owner is
      // recovery evidence, not a reason to wait forever or to replay input.
      if ((!controller || controller.kind !== 'backend') && !this.restoredRunWaits.has(runId)) {
        return { settled: true, observation: null };
      }
      return { settled: false, active: turn?.state === 'active' };
    };

    const initial = readLocalTurn();
    if (initial.settled) return initial.observation;

    // A refused message gets no turn. Observe both a new refusal and one already on Home.
    const ended = new AbortController();
    const waitSignal = signal ? AbortSignal.any([signal, ended.signal]) : ended.signal;
    let refuse!: (code: string) => void;
    const refused = new Promise<Readonly<{ refusedCode: string }>>(resolve => { refuse = refusedCode => resolve({ refusedCode }); });
    const onRefused = (refusedRunId: string, localId: string, code: string) => {
      if (refusedRunId === runId && localId === localInputId) refuse(code);
    };
    const waitForLocalTurn = async () => {
      let observedAttention: boolean | undefined;
      while (true) {
        const current = readLocalTurn();
        if (current.settled) return current.observation;
        const wait = this.waitForRunStateChange(runId, waitSignal);
        if (readLocalTurn().settled) this.emitPublicStateUpdated(runId);
        const run = current.active && onAttention ? this.runs.get(runId) : undefined;
        if (run && onAttention) {
          const waiting = this.readRunAttention(run, this.controllers.get(runId)) !== undefined;
          if (waiting !== observedAttention) {
            observedAttention = waiting;
            await Promise.all([wait, onAttention(waiting)]);
            continue;
          }
        }
        await wait;
      }
    };
    this.inputRefusalWaiters.add(onRefused);
    try {
      const priorRefusal = this.readRefusedInputCode(runId, localInputId).then<ExecutionRunInputTurnWaitResult, ExecutionRunInputTurnWaitResult>(
        code => code ? { refusedCode: code } : refused,
        () => {
          const current = readLocalTurn();
          return initial.active || current.settled || current.active ? refused : { unavailable: true } as const;
        },
      );
      return await Promise.race([refused, waitForLocalTurn(), priorRefusal]);
    } finally {
      this.inputRefusalWaiters.delete(onRefused);
      ended.abort();
    }
  }

  private endWaitsForRefusedInput(runId: string, localId: string, code: string): void {
    for (const waiter of this.inputRefusalWaiters) waiter(runId, localId, code);
  }

  /** The code on the queue row of a message this Run refused earlier. */
  private async readRefusedInputCode(runId: string, localInputId: string): Promise<string | null> {
    const rows = await this.sessionInteractionHost?.session.listExecutionRunPendingDeliveryStatuses?.(runId) ?? [];
    const status = rows.find(row => row.localId === localInputId)?.deliveryStatus;
    return status?.status === 'blocked' && status.reason === 'provider_rejected_before_acceptance'
      ? status.runtimeIssueV1?.code ?? status.reason : null;
  }

  private projectInputTurns(
    run: ExecutionRunState,
    controller: ExecutionRunController | undefined,
  ): ExecutionRunState['inputTurns'] {
    return projectExecutionRunInputTurns({
      runId: run.runId,
      retained: run.inputTurns,
      controller,
      reader: this.runOccurrenceWitnesses.reader,
    });
  }

  private readRunAttention(run: ExecutionRunState, controller: ExecutionRunController | null | undefined): ExecutionRunPublicState['attention'] {
    const pending = run.status === 'running' && controller?.kind === 'backend'
      ? [...controller.backend.readPendingPermissionRequests?.() ?? []].sort((left, right) => left.requestId < right.requestId ? -1 : left.requestId > right.requestId ? 1 : 0) : [];
    if (pending.length === 0) return undefined;
    const questionRequestIds = pending.filter(request => request.question).map(request => request.requestId);
    const onlyQuestions = questionRequestIds.length === pending.length;
    const requests = pending.flatMap(request => typeof request.createdAt === 'number' && Number.isSafeInteger(request.createdAt) && request.createdAt >= 0
      ? [{ requestId: request.requestId, createdAt: request.createdAt,
        ...(request.nativeChoices === undefined ? {} : {
          nativeChoices: request.nativeChoices === null ? null : { ...request.nativeChoices, choices: [...request.nativeChoices.choices] },
        }) }] : []);
    return {
      kind: onlyQuestions ? 'user_action_required' : 'permission_required',
      requestIds: pending.map(request => request.requestId),
      ...(questionRequestIds.length > 0 && !onlyQuestions ? { questionRequestIds } : {}),
      ...(requests.length === pending.length ? { requests } : {}),
    };
  }

  /** The open question is the only source: this process holds it, or the daemon tells the Session's process about it. */
  private waitsForProjectSetupAnswer(run: ExecutionRunState, controller: ExecutionRunController | null): boolean {
    return run.status === 'running' && ((controller?.kind === 'backend' && controller.projectSetupQuestionOpen === true)
      || (run.projectSetup !== undefined && readExecutionRunProjectSetupSnapshot(run.projectSetup)?.setupReview !== undefined));
  }

  readUsageLimitRecoveryTarget(runId: string, requesterAccountId: string): ExecutionRunGetResponse['usageLimitRecoveryTarget'] {
    const run = this.runs.get(runId);
    if (run?.status !== 'running' || !isInstalledAccountExecutionRun({ run, installedAccountId: requesterAccountId })) return undefined;
    const controller = this.controllers.get(runId);
    return controller?.kind === 'backend' ? controller.recoveryWait?.visible?.target : undefined;
  }

  projectDetachedRunOffers(run: ExecutionRunState, attention: ExecutionRunPublicState['attention']): Pick<ExecutionRunGetResponse, 'permissionOffers' | 'questionOffers'> {
    const controller = this.controllers.get(run.runId);
    const store = controller?.kind === 'backend' ? controller.currentInputPermissionRequestStore?.store : undefined;
    if (!attention || !store?.readOutstandingRequest) return {};
    return runInExecutionRunTranscriptSecretScope(this.readRunTranscriptSecrets(run.runId), () => {
      const permissionOffers = readExecutionRunAttentionRequestIds(attention, 'approval').flatMap(requestId => {
        const request = store.readOutstandingRequest?.(requestId);
        if (!request) return [];
        const offer = ExecutionRunPermissionOfferSchema.safeParse({
          requestId,
          tool: redactTranscriptSecrets(request.toolName),
          arguments: redactTranscriptSecrets(request.toolInput),
          createdAt: request.createdAt,
          mcpTool: redactTranscriptSecrets(request.mcpTool),
        });
        return offer.success ? [offer.data] : [];
      });
      const questionOffers = readExecutionRunAttentionRequestIds(attention, 'decision').flatMap(requestId => {
        const request = store.readOutstandingRequest?.(requestId);
        if (!request) return [];
        const questions = readStructuredQuestionPermissionQuestions(request).map(question => {
          const presentation = {
            prompt: redactTranscriptSecrets(question.prompt),
            ...(question.description === undefined ? {} : { description: redactTranscriptSecrets(question.description) }),
          };
          if (question.type === 'text') return { ...question, ...presentation };
          return { ...question, ...presentation, choices: question.choices.map(choice => ({
            ...choice, label: redactTranscriptSecrets(choice.label),
            ...(choice.description === undefined ? {} : { description: redactTranscriptSecrets(choice.description) }),
          })) };
        });
        // A legacy answer key may be the prompt or choice text itself. A masked key
        // would no longer address the original question, so omit that whole form.
        if (questions.some(question => redactTranscriptSecrets(question.id) !== question.id
          || (question.type !== 'text' && question.choices.some(choice => redactTranscriptSecrets(choice.id) !== choice.id)))) return [];
        const offer = ExecutionRunQuestionOfferSchema.safeParse({ requestId, questions });
        return offer.success ? [offer.data] : [];
      });
      return {
        ...(permissionOffers.length ? { permissionOffers } : {}),
        ...(questionOffers.length ? { questionOffers } : {}),
      };
    });
  }

  projectPublicState(run: ExecutionRunState): ExecutionRunPublicState {
    const ctrl = this.controllers.get(run.runId) ?? null;
    const inputTurns = this.projectInputTurns(run, ctrl ?? undefined);
    const availableActionIds = getExecutionRunAvailableActionIds(run, ctrl, this.readRunProfileCatalog(run.runId));
    const attention = this.readRunAttention(run, ctrl);
    const voiceImageDestination = run.status === 'running' && ctrl?.kind === 'voice_agent'
      ? this.voiceAgentManager.getImageDestination(ctrl.voiceAgentId) : undefined;
    return {
      ...(voiceImageDestination ? { voiceImageDestination } : {}),
      ...projectExecutionRunPublicState(
        { ...run, ...(inputTurns ? { inputTurns } : {}) },
        ctrl,
        ctrl?.kind === 'voice_agent' ? this.voiceAgentManager.isTurnInFlight(ctrl.voiceAgentId) : undefined,
      ),
      ...(availableActionIds.length > 0 ? { availableActionIds: [...availableActionIds] } : {}),
      ...(attention ? { attention } : {}),
      ...(this.waitsForProjectSetupAnswer(run, ctrl) ? { waitingFor: 'project_setup_answer' as const } : {}),
    };
  }

  getPublic(runId: string): ExecutionRunPublicState | null {
    const run = this.runs.get(runId);
    return run ? this.projectPublicState(run) : null;
  }

  listPublic(): readonly ExecutionRunPublicState[] {
    const out: ExecutionRunPublicState[] = [];
    for (const run of this.runs.values()) {
      out.push(this.projectPublicState(run));
    }
    return out;
  }

  private isRunInputUnavailable(run: ExecutionRunState, returningWaitingInputs = false): boolean {
    const controller = this.controllers.get(run.runId);
    // A one-shot Run takes messages only while it works, and only where its profile allows it.
    if (run.runClass === 'bounded') {
      return run.status !== 'running' || Boolean(controller && (controller.cancelled || controller.kind !== 'backend'
        || (controller.runtimeId !== null && !controller.boundedInput)));
    }
    // Lifecycle owns ordinary-input admission as well as retained recovery.
    // A scheduled return can outlive the occurrence that ended.
    if (returningWaitingInputs && run.status === 'running') return false;
    const lifecycle = resolveExecutionRunLifecycle(run, returningWaitingInputs ? null : controller ?? null, 'input').projection.state;
    if (lifecycle === 'unavailable') return true;
    // A retiring controller belongs to recovery. Only a current Agent can rule out input by capability.
    if (lifecycle !== 'current' || !controller) return false;
    return controller.kind !== 'backend'
      // Lazy runtime capabilities are unknown until this occurrence is provisioned.
      || (controller.runtimeId !== null && controller.backend.interaction == null);
  }

  listPublicForRequest(
    request: ExecutionRunListRequest,
    scopeSessionId: string | null,
    requester: ExecutionRunState['requesterWorkAttributionV1'],
    protectedObservationAccountId: string | null | undefined,
    scopedWorkProof: DetachedWorkProof | null | undefined,
    requesterAccountId?: string,
    around?: ExecutionRunAroundRequest,
  ): ReturnType<ExecutionRunHostBridgeContract['listPublicForRequest']> {
    if (scopeSessionId === null && !requester) return null;
    const selected: ExecutionRunState[] = [];
    for (const run of this.runs.values()) {
      if (!this.isRunInRequestScope(run, scopeSessionId, requester)) {
        continue;
      }
      if (protectedObservationAccountId !== undefined
        && !isExecutionRunInRequesterAccountScope(run, protectedObservationAccountId ?? undefined)) {
        continue;
      }
      if (around && !isExecutionRunInRequesterAccountScope(run, requesterAccountId,
        protectedObservationAccountId === undefined ? this.runtimeAccountId : undefined)) continue;
      selected.push(run);
    }

    if (around) {
      if (!requesterAccountId) return null;
      let proof = scopedWorkProof;
      if (scopeSessionId === null && proof === undefined) {
        const caller = selected.find(run => run.runId === around.callerRunId);
        if (!caller) return null;
        // An admitted detached Run without new ingress proof carries its own retained work key.
        proof = { key: caller.guestWorkKey };
      }
      const checkedKeys = proof ? new Map<string, boolean>() : undefined;
      const projection = projectExecutionRunAround(
        selected.filter(run => this.matchesScopedWorkProof(run, proof, checkedKeys)),
        around, scopeSessionId, this.machineId, run => this.isRunWorking(run), run => !this.isRunInputUnavailable(run),
      );
      return projection ? { runs: [], around: projection } : null;
    }

    let runsOmittedForProof = 0;
    const checkedKeys = scopedWorkProof ? new Map<string, boolean>() : undefined;
    const visible = applyExecutionRunListRequest(selected, request, run => {
      if (this.matchesScopedWorkProof(run, scopedWorkProof, checkedKeys)) return true;
      runsOmittedForProof++;
      return false;
    });
    const runs = visible.map((run) => {
      const state = projectExecutionRunStateForRequester(run, this.projectPublicState(run), requesterAccountId);
      if (request.forRunnerReplacement === RUNNER_REPLACEMENT_RUN_LIST_REQUEST.forRunnerReplacement
        && state.turnInFlight === false && this.hasUnsettledRunInput(run.runId)) {
        return { ...state, turnInFlight: true };
      }
      return state;
    });
    return { runs, ...(runsOmittedForProof > 0 ? { runsOmittedForProof } : {}) };
  }

  getDepthByRunId(runId: string): number | null {
    const run = this.runs.get(runId);
    return run ? run.depth : null;
  }

  getDepthByCallId(callId: string, scopeSessionId?: string | null): number | null {
    for (const run of this.runs.values()) {
      if (scopeSessionId !== undefined && run.sessionId !== scopeSessionId) continue;
      if (run.callId === callId) return run.depth;
    }
    return null;
  }

  /** The Run's terminal writer masks with the Run's own store wherever its settlement was triggered. */
  private async finishRun(
    runId: string,
    next: Omit<
      ExecutionRunState,
      | 'runId'
      | 'callId'
      | 'sidechainId'
      | 'sessionId'
      | 'depth'
      | 'intent'
      | 'backendTarget'
      | 'backendId'
      | 'instructions'
      | 'permissionMode'
      | 'retentionPolicy'
      | 'runClass'
      | 'ioMode'
      | 'startedAtMs'
      | 'resumeHandle'
    > & {
      status: ExecutionRunState['status'];
      finishedAtMs: number;
    },
    toolResult: { output: any; isError?: boolean; meta?: Record<string, unknown> },
    structuredMeta?: ExecutionRunStructuredMeta,
    pendingReturn?: PendingRunInputReturn,
  ): Promise<void> {
    await runInExecutionRunTranscriptSecretScope(this.readRunTranscriptSecrets(runId),
      () => this.finishRunInRunSecretScope(runId, next, toolResult, structuredMeta, pendingReturn));
  }

  private async settleRunRequests(
    run: ExecutionRunState,
    inputStore: ExecutionRunPermissionRequestStore | undefined,
    turn?: ExecutionRunRequestTurn,
  ): Promise<void> {
    try {
      const store = inputStore ?? (run.sessionId === null ? null : this.getPermissionRequestStore?.());
      await store?.cancelRunRequests?.(run.runId, turn);
    } catch {
      logger.warnLocalFile('[EXECUTION RUN] Run request settlement failed', { runId: run.runId });
    }
  }

  private async finishRunInRunSecretScope(
    runId: string,
    next: Omit<
      ExecutionRunState,
      | 'runId'
      | 'callId'
      | 'sidechainId'
      | 'sessionId'
      | 'depth'
      | 'intent'
      | 'backendTarget'
      | 'backendId'
      | 'instructions'
      | 'permissionMode'
      | 'retentionPolicy'
      | 'runClass'
      | 'ioMode'
      | 'startedAtMs'
      | 'resumeHandle'
    > & {
      status: ExecutionRunState['status'];
      finishedAtMs: number;
    },
    toolResult: { output: any; isError?: boolean; meta?: Record<string, unknown> },
    structuredMeta?: ExecutionRunStructuredMeta,
    pendingReturn?: PendingRunInputReturn,
  ): Promise<void> {
    let terminalTransitionClaimed = false;
    const reportArtifacts = this.reportArtifacts;
    const controllerAtSettlement = this.controllers.get(runId);
    const pending = this.reportPublications.get(runId);
    const publication = reportArtifacts ? pending ?? new AbortController() : undefined;
    const stopPublication = publication ? () => abortExecutionRunReportPublication(publication) : undefined;
    const ownPublication = publication && !pending;
    if (ownPublication) {
      this.reportPublications.set(runId, publication);
      const run = this.runs.get(runId);
      const canReturnCompletedTurn = next.status === 'cancelled' && run?.runClass === 'long_lived' && run.settleSavedTask;
      if (controllerAtSettlement?.cancelled && !canReturnCompletedTurn) stopPublication?.();
      if (controllerAtSettlement) controllerAtSettlement.stopReportPublication = stopPublication;
    }
    const parentSession = this.sessionInteractionHost?.session;
    const repeatUntilHomeAnswers = parentSession?.repeatUntilHomeAnswers?.bind(parentSession);
    try {
      terminalTransitionClaimed = await finishExecutionRun({
        runId,
        next,
        toolResult,
        structuredMeta,
        runs: this.runs,
        controllers: this.controllers,
        budgetRegistry: this.budgetRegistry,
        installedAccountId: this.runtimeAccountId,
        parentProvider: this.parentProvider,
        sendAcp: this.sendAcp,
        enqueueMarkerWrite: this.enqueueMarkerWrite.bind(this),
        terminalMarkerWritePromises: this.terminalMarkerWritePromises,
        ...(reportArtifacts && publication ? {
          reportArtifacts,
          reportPublicationSignal: AbortSignal.any([publication.signal, this.reportPublicationShutdown.signal]),
        } : {}),
        settleRequests: (run, controller) => {
          const session = this.sessionInteractionHost?.session;
          if (session?.sessionId === run.sessionId) {
            void session.publishRunHelperActivity?.({
              kind: 'settle', runId: run.runId, updatedAt: next.finishedAtMs,
            }).catch(() => logger.warnLocalFile('[ExecutionRun] Could not settle helper activity', { runId: run.runId }));
          }
          return this.settleRunRequests(run, controller?.kind === 'backend'
            ? controller.currentInputPermissionRequestStore?.store : undefined);
        },
        onWorkerUpdateRetained: input => this.acceptRetainedWorkerUpdate(input),
        profileCatalog: this.readRunProfileCatalog(runId),
        ...(this.reviewComments ? {
          reviewComments: this.reviewComments,
          ...(repeatUntilHomeAnswers ? { reviewRoundSettlementDelivery: {
            repeatUntilHomeAnswers,
            signal: AbortSignal.any([this.reportPublicationShutdown.signal, this.homeRefused.signal]),
          } } : {}),
        } : {}),
      });
      // Stop retires the native writer before a provider cancellation event can
      // arrive. Use its existing host terminal fact and exact admitted turn.
      const controller = this.controllers.get(runId);
      const session = this.sessionInteractionHost?.session;
      const stoppedTurn = controller?.kind === 'backend' ? controller.lastInputTurn : undefined;
      if (terminalTransitionClaimed && next.status === 'cancelled' && stoppedTurn?.state === 'cancelled'
        && session && this.runs.get(runId)?.sessionId === session.sessionId) {
        const reply = fulfillExecutionRunInputReply({ session, turnId: stoppedTurn.turnId, inputIds: stoppedTurn.inputIds,
            outcome: { kind: 'cancelled' }, ...(stoppedTurn.committedPartialResultLocalId ? {
              nativeResult: { runId, sidechainId: this.runs.get(runId)!.sidechainId, localId: stoppedTurn.committedPartialResultLocalId },
            } : {}), isCurrent: () => !this.isRunControllerReplaced(runId, controller) }).catch(() => {
              // Original custody remains pending and observable if publication is unavailable.
              logger.warn('[EXECUTION RUN] Cancelled input reply publication unavailable', { runId });
            });
        // A person's Stop does not wait for Home's answer. When the host itself ends, this is the last
        // moment to tell a waiting sender, because its Session connection closes next.
        if (this.disposePromise) await reply;
      }
    } catch (error) {
      terminalTransitionClaimed = this.runs.get(runId)?.status !== 'running';
      throw error;
    } finally {
      if (ownPublication) {
        this.reportPublications.delete(runId);
        if (controllerAtSettlement?.stopReportPublication === stopPublication && controllerAtSettlement)
          controllerAtSettlement.stopReportPublication = undefined;
      }
      this.emitPublicStateUpdated(runId);
      const completedRun = this.runs.get(runId);
      if (terminalTransitionClaimed && completedRun && completedRun.status !== 'running') {
        if (completedRun.runClass === 'long_lived' && completedRun.sessionId === this.sessionInteractionHost?.session.sessionId) {
          if (pendingReturn === 'before_close') {
            // Use the last live publisher. When the connection is gone, leave the durable rows for the next host.
            await this.reconcileExecutionRunPendingDeliveries(runId, false, {}).catch(() => {
              logger.warn('[EXECUTION RUN] Waiting messages of a finished Run could not be returned', { runId });
            });
          } else if (pendingReturn !== 'caller') {
            this.returnWaitingRunInputs(runId, pendingReturn);
          }
        }
        void this.emitLifecycleHookEvent({
          eventId: 'executionRun.completed',
          runId,
          payload: {
            sessionId: completedRun.sessionId,
            runId,
            status: completedRun.status === 'succeeded'
              ? 'succeeded'
              : completedRun.status === 'cancelled'
                ? 'canceled'
                : 'failed',
            ...(completedRun.error ? { error: completedRun.error } : {}),
          },
        });
        // Everything this Run stores is written; a later resume's launch registers again. Drop only this
        // Run's reference: a follow-up child shares its running parent's store, which must outlive the child.
        this.runTranscriptSecrets.delete(runId);
        // Evict live-only transient host closures, credentials, and settings on settlement so
        // completed runs never pin accountSettings, SCM handles, setup watchers, or auth tokens.
        // A retained requester proof stays: without it a later resume could pass for the owner's own Run.
        if (this.runs.get(runId) === completedRun) {
          const {
            runtimeSettings: _runtimeSettings,
            requesterReviewPorts: _requesterReviewPorts,
            scmComparisonOperations: _scmComparisonOperations,
            executionAuthorization: _executionAuthorization,
            broughtStartContent,
            projectSetup,
            actionInvocation: _actionInvocation,
            launch,
            ...settledState
          } = completedRun;
          const reviewAdmission = keptReviewAdmission(completedRun);
          const settledProjectSetup = settleExecutionRunProjectSetup(projectSetup);
          const settledLaunch = launch
            ? (() => {
                const {
                  connectedServicesRegistration: _registration,
                  connectedServicesSelectionAgent: _selectionAgent,
                  ...persistedLaunch
                } = launch;
                return persistedLaunch;
              })()
            : undefined;
          this.runs.set(runId, {
            ...settledState,
            ...(broughtStartContent && completedRun.retentionPolicy === 'resumable' ? { broughtStartContent } : {}),
            ...(reviewAdmission ? { executionAuthorization: reviewAdmission } : {}),
            ...(settledLaunch ? { launch: settledLaunch } : {}),
            ...(settledProjectSetup ? { projectSetup: settledProjectSetup } : {}),
          });
        }
      }
    }
  }

  /** Publication does not take or acknowledge the retained parent input. */
  setWorkerUpdatePublisher(
    sessionId: string,
    publish: (input: Pick<PreparedWorkerContextItem, 'localId' | 'update'>) => Promise<void>,
  ): () => void {
    const binding = { sessionId, publish };
    this.workerUpdatePublisher = binding;
    void this.recoverWorkerUpdates({ missedResultsSessionId: sessionId }).catch(() => {
      logger.warn('[EXECUTION RUN] Parent completion publication recovery unavailable', { sessionId });
    });
    return () => {
      if (this.workerUpdatePublisher === binding) this.workerUpdatePublisher = null;
    };
  }

  /** The host's own input to a Run goes on with the work it has, for its person and within its limits. */
  private buildRunInputAdmission(runId: string): ReturnType<typeof buildTrustedHostSessionInputAdmissionV1> {
    const launch = this.runs.get(runId)?.launch;
    return buildTrustedHostSessionInputAdmissionV1(null, launch?.actionRequestAttributionV1, launch?.workPermissionAuthority?.admittedPermissionCeiling);
  }

  private observeQuietRunPermissionWait(runId: string, controller = this.controllers.get(runId)): void {
    if (controller?.kind !== 'backend') return;
    this.quietDeadlines.get(controller)?.changeWait('answer', (controller.backend.readPendingPermissionRequests?.().length ?? 0) > 0);
  }

  private returnQuietRunUpdate(runId: string, evidence: HelperQuietEvidence): void {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const update = runInExecutionRunTranscriptSecretScope(this.readRunTranscriptSecrets(runId), () =>
      composeExecutionRunQuietWorkerUpdate(run, randomUUID(), redactTranscriptSecrets(evidence)));
    if (!update) return;
    void this.enqueueMarkerWrite(runId, () => retainExecutionRunWorkerUpdate(update))
      .then(() => this.acceptRetainedWorkerUpdate(update))
      .catch(() => logger.warnLocalFile('[EXECUTION RUN] Quiet update could not be retained', { runId }));
  }

  private async acceptRetainedWorkerUpdate(input: RetainedExecutionRunWorkerUpdate): Promise<void> {
    this.workerUpdates.set(input.localId, input);
    await this.publishWorkerUpdate(input, true);
  }

  private async publishWorkerUpdate(input: RetainedExecutionRunWorkerUpdate, wakeSession = false): Promise<void> {
    const originalStarterId = input.parentRunId;
    if (originalStarterId) {
      // Only the owning Session can admit a new input for a Run. The Run's requester, not metadata access, decides who gets it.
      const session = this.sessionInteractionHost?.session;
      if (session?.sessionId !== input.sessionId) return;
      const isTerminal = input.update.ownerState !== 'running';
      const originalStarter = { kind: 'execution_run', sessionId: input.sessionId, runId: originalStarterId } as const;
      try {
        const { workerId } = input.update;
        const source = this.runs.get(workerId) ?? (await readRetainedExecutionRunRecord(workerId))?.state;
        const originalRequest = readRetainedExecutionRunStarter(source)?.requestLocalId;
        const starter = { ...originalStarter, ...(originalRequest ? { requestLocalId: originalRequest } : {}) };
        const route = await this.routeWorkerReturn({
          starter, requesterAccountId: input.actionRequestAttributionV1?.requester?.accountId, isTerminal, source,
          retry: async () => {
            if (this.workerUpdates.get(input.localId) === input) await this.publishWorkerUpdate(input);
          },
        });

        if (route.kind === 'openable') {
          if (route.reason === 'starter_stopped' || (!isTerminal && route.reason !== 'starter_unavailable')) {
            this.projectWorkerUpdate(input).acknowledgeAccepted();
          }
          return;
        }
        if (!isTerminal && route.meantFor) {
          this.projectWorkerUpdate(input).acknowledgeAccepted();
          return;
        }
        if (route.recipient.kind === 'execution_run') {
          if (!route.delivery) {
            await this.publishWorkerUpdateCard(input);
            return;
          }
          if (!session.enqueueSessionUserMessageWithDisposition || this.takenWorkerUpdateWakes.has(input.localId)) return;
          const returnedAnswer: SessionInputReturnedAnswerV1 | undefined = isTerminal ? {
            startedWork: { kind: 'execution_run', sessionId: input.sessionId, runId: workerId, localId: input.localId },
            ...(route.meantFor ? { meantFor: route.meantFor }
              : starter.requestLocalId ? { requestSessionId: input.sessionId, requestLocalId: starter.requestLocalId } : {}),
            outcome: input.update.ownerState === 'succeeded' ? 'answer'
              : input.update.ownerState === 'cancelled' ? 'cancelled' : 'failed',
            delivery: 'wake',
          } : undefined;
          this.takenWorkerUpdateWakes.add(input.localId);
          try {
            if (await this.enqueueExecutionRunReturn(session.enqueueSessionUserMessageWithDisposition.bind(session),
              route.recipient.runId, route.delivery, input, returnedAnswer, source) === 'accepted') {
              this.projectWorkerUpdate(input).acknowledgeAccepted();
            }
          } finally {
            this.takenWorkerUpdateWakes.delete(input.localId);
          }
          return;
        }
        if (!route.meantFor || this.workerUpdates.get(input.localId) !== input) return;
        if (await this.deliverWorkerUpdateToSuccessor(input)) return;
        const { parentRunId: _starter, ...report } = input;
        input = { ...report, update: { ...input.update, meantFor: route.meantFor }, wakeParent: true };
        this.workerUpdates.set(input.localId, input);
        wakeSession = true;
      } catch {
        logger.warn('[EXECUTION RUN] Retained return could not be routed', { runId: originalStarterId });
        return;
      }
    } else if (await this.deliverWorkerUpdateToSuccessor(input)) return;
    await this.publishWorkerUpdateCard(input);
    if (wakeSession) for (const wake of this.workerUpdateWaiters) wake(input.sessionId);
  }

  /** Called only when the existing return walk reaches the Run's Session. */
  private async deliverWorkerUpdateToSuccessor(input: RetainedExecutionRunWorkerUpdate): Promise<boolean> {
    const successor = await readExecutionRunWorkerUpdateSuccessor(input);
    if (!successor) return false;
    const host = this.sessionInteractionHost;
    const binding = host?.session.getServerBinding?.();
    const machineAdmissionTransport = host?.session.getMachineAdmissionTransport?.();
    if (this.takenWorkerUpdateWakes.has(input.localId)) return true;
    const warnUnavailable = (code: string) => {
      logger.warn('[EXECUTION RUN] Could not return result to the successor Session', { runId: input.update.workerId, code });
    };
    if (host?.session.sessionId !== input.sessionId || !binding || !machineAdmissionTransport) {
      warnUnavailable('session_input_target_unavailable');
      return true;
    }

    this.takenWorkerUpdateWakes.add(input.localId);
    const signal = this.reportPublicationShutdown.signal;
    try {
      // The recipient may have changed while the retained report was read.
      const current = await readExecutionRunWorkerUpdateSuccessor(input);
      if (!current) return false;
      const sourceContent = host.session.getStoredContentEncryptionContext?.();
      const credentials = await host.readOwnerAccountCredentials?.();
      if (!sourceContent || !credentials) {
        warnUnavailable('content_unavailable');
        return true;
      }
      if (!this.runtimeAccountId || readAccountIdFromToken(credentials.token) !== this.runtimeAccountId) {
        warnUnavailable('session_input_source_authority_mismatch');
        return true;
      }

      const source = { sourceSessionId: input.sessionId, runId: input.update.workerId, terminalEventId: current.terminalEventId };
      const localId = deriveStartedExecutionRunHandoverLocalIdV1(source);
      const meantFor = { kind: 'execution_run' as const, sessionId: source.sourceSessionId, runId: source.runId };
      const admission = buildTrustedHostSessionInputAdmissionV1(null);
      const snapshot = host.session.getServerFeaturesSnapshot?.();
      const { sendSessionMessage } = await import('@/session/services/sendSessionMessage');
      const result = await runWithServerHttpBaseUrl(binding.serverUrl, () => sendSessionMessage({
        credentials, idOrPrefix: current.sessionId, serverId: binding.serverId, localId, signal,
        ...(sourceContent.mode === 'e2ee' ? { requireOwnBoundResultKey: true } : {}),
        ...(snapshot ? { serverFeaturesSnapshot: snapshot } : {}),
        machineAdmissionTransport, wait: false, timeoutMs: resolveSessionMessageAdmissionTimeoutMs(),
        message: renderWorkerUpdatePromptBlockV1({ ...input.update, meantFor }),
        executionAuthority: 'account_automation', unattendedStart: true, informationDelivery: 'returned_answer',
        resumeInactiveSession: true, requestedAction: { v: 1, kind: 'enqueue' },
        inputAdmission: { ...admission, request: { ...admission.request, returnedAnswer: {
          startedWork: { kind: 'execution_run_handover', sessionId: current.sessionId, ...source, localId },
          meantFor, senderSessionId: source.sourceSessionId, delivery: 'wake',
          outcome: input.update.ownerState === 'succeeded' ? 'answer' : input.update.ownerState === 'cancelled' ? 'cancelled' : 'failed',
          ...(input.finishedAtMs === undefined ? {} : { finishedAtMs: input.finishedAtMs }),
        } } },
      }));
      const admissionResult = result.admissionResult;
      if (admissionResult?.status === 'accepted' || admissionResult?.status === 'alreadyAccepted') {
        this.projectWorkerUpdate(input, true).acknowledgeAccepted();
        await this.workerUpdateAcknowledgements;
      } else if (admissionResult?.status === 'rejected' || admissionResult?.status === 'outcomeUnknown') {
        warnUnavailable(admissionResult.code);
      } else if (!result.ok) {
        warnUnavailable(result.code);
      }
    } catch (error) {
      warnUnavailable(readExecutionRunErrorCode(error) ?? 'session_input_outcome_unknown');
    } finally {
      this.takenWorkerUpdateWakes.delete(input.localId);
    }
    return true;
  }

  private async publishWorkerUpdateCard(input: RetainedExecutionRunWorkerUpdate): Promise<boolean> {
    const binding = this.workerUpdatePublisher;
    try {
      if (binding?.sessionId === input.sessionId) await binding.publish(input);
      return true;
    } catch {
      // Keep sealed custody. Ordinary intake retries the same transcript identity.
      logger.warn('[EXECUTION RUN] Parent completion card publication unavailable', { sessionId: input.sessionId });
      return false;
    }
  }

  private async preparePersonInputReports(run: ExecutionRunState, controller: ExecutionRunBackendController, localId: string, held?: boolean) {
    if (!(held ?? await this.readRunWorkerReportHold(run, { acceptingLocalId: localId }))) return undefined;
    const { runId } = run;
    try {
      const stoppedTurn = controller.personStopTurnId;
      await this.workerUpdateAcknowledgements;
      let reportUnavailable = false;
      const pending = await readPendingExecutionRunWorkerUpdates(
        () => { reportUnavailable = true; }, this.workerUpdates.values(),
      );
      if (reportUnavailable) return undefined;
      const reports: RetainedExecutionRunWorkerUpdate[] = [];
      for (const report of pending) {
        if (report.parentRunId !== runId || report.sessionId !== run.sessionId || report.update.ownerState === 'running'
          || this.takenWorkerUpdateWakes.has(report.localId)) continue;
        const source = this.runs.get(report.update.workerId) ?? (await readRetainedExecutionRunRecord(report.update.workerId))?.state;
        if (!this.sameWorkerReturnRequester(run, source, report.actionRequestAttributionV1?.requester?.accountId)) continue;
        const retained = this.workerUpdates.get(report.localId) ?? report;
        this.workerUpdates.set(retained.localId, retained);
        if (!await this.publishWorkerUpdateCard(retained)) return undefined;
        reports.push(retained);
      }
      reports.sort((left, right) => (left.finishedAtMs ?? 0) - (right.finishedAtMs ?? 0));
      return {
        text: reports.map(report => renderWorkerUpdatePromptBlockV1(report.update)).join('\n\n'),
        acknowledgeAccepted: () => {
          if (controller.personStopTurnId === stoppedTurn) controller.personStopTurnId = null;
          for (const report of reports) this.projectWorkerUpdate(report).acknowledgeAccepted();
          // Results of Sessions and Workflows waited for the same message.
          void this.recoverWorkerUpdates({ startedSessionSourceReconnected: true }).catch(() =>
            logger.warn('[EXECUTION RUN] Held returns could not be retried', { runId }));
          if (run.sessionId !== null) publishSessionWorkflowOriginInvalidation(run.sessionId);
        },
      };
    } catch {
      logger.warn('[EXECUTION RUN] Held completion context unavailable', { runId });
      return undefined;
    }
  }

  private readCurrentRunWorkerReportHold(runId: string): boolean | undefined {
    const controller = this.controllers.get(runId);
    return controller?.kind === 'backend' && controller.personStopTurnId !== undefined
      ? controller.personStopTurnId !== null : undefined;
  }

  private async readRunWorkerReportHold(
    run: ExecutionRunState,
    { acceptingLocalId, claimedReport, signal }: Readonly<{ acceptingLocalId?: string; claimedReport?: true; signal?: AbortSignal }> = {},
  ): Promise<boolean | undefined> {
    const session = this.sessionInteractionHost?.session;
    const shutdown = this.reportPublicationShutdown.signal;
    const readSignal = signal ? AbortSignal.any([signal, shutdown]) : shutdown;
    const preparingClaim = claimedReport || acceptingLocalId !== undefined;
    const stopped = await resolveWorkerReportHold(
      () => this.readCurrentRunWorkerReportHold(run.runId),
      () => run.terminalOccurrenceId || run.status === 'cancelled'
        ? session?.readWhetherPersonStoppedSinceInput?.(
          readSignal, { sidechainId: run.sidechainId, acceptingLocalId }, claimedReport ? undefined : { waitForHome: true },
        ) : undefined,
      readSignal,
    );
    if (stopped === undefined && preparingClaim) throw { status: 'preparation_pending' };
    if (!stopped || !claimedReport) return stopped;

    const queued = await session?.listExecutionRunPendingDeliveryStatuses?.(run.runId).catch(() => undefined);
    // The report has not reached the Agent. Return it and use Pending's existing paced preparation retry.
    if (!queued) throw { status: 'preparation_pending' };
    return this.readCurrentRunWorkerReportHold(run.runId) !== false && !queued.some(isQueuedRunPersonMessage);
  }

  private sameWorkerReturnRequester(run: ExecutionRunState, source: ExecutionRunState | undefined, admittedRequesterAccountId: string | undefined): boolean {
    const requesterAccountId = source ? this.readWorkerReturnRequester(source) : admittedRequesterAccountId;
    return requesterAccountId ? this.readWorkerReturnRequester(run) === requesterAccountId
      : isUnnamedOwnerExecutionRun(source) && isUnnamedOwnerExecutionRun(run);
  }

  async deliverWorkflowRunReturn(offer: WorkflowRunReturnOffer, signal: AbortSignal): Promise<'accepted' | 'openable' | 'unavailable'> {
    const session = this.sessionInteractionHost?.session;
    const { starter, update, promptUpdate, finishedAtMs, actionRequestAttributionV1 } = offer;
    if (signal.aborted || session?.sessionId !== starter.sessionId || !session.enqueueSessionUserMessageWithDisposition) return 'unavailable';
    const requester = actionRequestAttributionV1?.requester;
    if (!requester) return 'openable';
    const route = await this.routeWorkerReturn({
      starter, requesterAccountId: requester.accountId, isTerminal: true,
      retry: async () => { publishSessionWorkflowOriginInvalidation(starter.sessionId); },
      signal,
      workflowReturn: { allowSessionFallback: requester.accountId === this.runtimeAccountId && session.hasOwnerMetadataAuthority?.() !== false },
    });
    if (signal.aborted || this.sessionInteractionHost?.session !== session) return 'unavailable';
    const occurrence = { kind: 'workflow_run' as const, sessionId: starter.sessionId,
      workflowRunId: update.workerId, starterRunId: starter.runId };
    const localId = deriveStartedWorkflowReturnLocalIdV1(occurrence);
    const startedWork = { ...occurrence, localId };
    if (route.kind === 'openable') {
      if (route.reason === 'starter_unavailable' || !session.checkWorkflowReturnAcceptance) return 'unavailable';
      const outcome = await session.checkWorkflowReturnAcceptance(startedWork, signal);
      return this.sessionInteractionHost?.session === session ? outcome : 'unavailable';
    }
    const runId = route.recipient.kind === 'execution_run' ? route.recipient.runId : undefined;
    const delivery = runId === undefined ? { v: 1, kind: 'enqueue' } as const : route.delivery;
    if (!delivery) return 'unavailable';
    return await this.enqueueExecutionRunReturn(session.enqueueSessionUserMessageWithDisposition.bind(session), runId, delivery, {
      ...offer, sessionId: starter.sessionId, localId, update: route.meantFor ? { ...update, meantFor: route.meantFor } : update,
      ...(promptUpdate && route.meantFor ? { promptUpdate: { ...promptUpdate, meantFor: route.meantFor } } : {}),
    }, {
      startedWork,
      ...(route.meantFor ? { meantFor: route.meantFor }
        : starter.requestLocalId ? { requestSessionId: starter.sessionId, requestLocalId: starter.requestLocalId } : {}),
      outcome: update.ownerState === 'succeeded' ? 'answer' : update.ownerState === 'cancelled' ? 'cancelled' : 'failed',
      delivery: 'wake',
      ...(finishedAtMs === undefined ? {} : { finishedAtMs }),
    }, undefined);
  }

  private routeWorkerReturn({ starter, requesterAccountId, isTerminal, source, retry, signal, workflowReturn }: Readonly<{
    starter: Extract<StartedByV1, { kind: 'execution_run' }>;
    requesterAccountId: string | undefined;
    isTerminal: boolean;
    source?: ExecutionRunState;
    retry: () => Promise<void>;
    signal?: AbortSignal;
    workflowReturn?: Readonly<{ allowSessionFallback: boolean }>;
  }>) {
    const sessionStarter: StartedByV1 | undefined = starter.sessionId ? { kind: 'session', sessionId: starter.sessionId } : undefined;
    return resolveWorkerReturnRecipient({
      starter,
      readStarter: async candidate => {
        if (candidate.kind === 'session') return { kind: 'accepts_return' };
        const { runId } = candidate;
        const recovery = this.controllers.has(runId) ? undefined : await this.recoverRetainedRun(runId);
        const run = this.runs.get(runId);
        if (!run || run.sessionId !== starter.sessionId) {
          return recovery === 'absent' ? { kind: 'ended', startedBy: sessionStarter } : { kind: 'unavailable' };
        }
        if (!this.sameWorkerReturnRequester(run, source, requesterAccountId)) {
          // This Run cannot receive the report or lend its own ancestry to the requester.
          if (run.status === 'cancelled' && !workflowReturn) return { kind: 'stopped' };
          return workflowReturn ? { kind: 'ended' } : { kind: 'ended', startedBy: sessionStarter };
        }
        if (!isTerminal && run.status !== 'running') return { kind: 'ended' };
        const controller = this.controllers.get(runId) ?? null;
        const stoppedByPerson = isTerminal ? await this.readRunWorkerReportHold(run, { signal }) : false;
        if (stoppedByPerson === undefined) return { kind: 'unavailable' };
        const lifecycle = run.status === 'cancelled' && stoppedByPerson
          ? resolveExecutionRunLifecycle(run, controller).projection.state : undefined;
        // Hold the result without delivering it or letting it walk past this starter.
        if (stoppedByPerson && (run.status !== 'cancelled'
          || lifecycle === 'recoverable_with_input' || lifecycle === 'recoverable')) {
          return { kind: 'accepts_return' };
        }
        const delivery = resolveExecutionRunReturnAction(run, controller);
        if (lifecycle === 'recovering' || delivery.kind === 'recovering') {
          if (controller && isTerminal) {
            void controller.terminalPromise.then(async () => {
              if (!this.disposePromise && this.controllers.get(runId) !== controller) await retry();
            }).catch(() => logger.warn('[EXECUTION RUN] Exact return admission retry failed', { runId }));
          }
          return { kind: 'unavailable' };
        }
        if (run.status === 'cancelled' && !workflowReturn) return { kind: 'stopped' };
        if (delivery.kind === 'closed' || run.status === 'cancelled') {
          return { kind: 'ended', startedBy: readRetainedExecutionRunStarter(run) ?? sessionStarter };
        }
        return { kind: 'accepts_return', delivery };
      },
      authorizeReturn: async (recipient: StartedByV1) => recipient.kind === 'execution_run'
        || recipient.sessionId === starter.sessionId && workflowReturn?.allowSessionFallback !== false
        ? { ok: true } : { ok: false, reason: 'outside_session' },
    });
  }

  private readAdmittedWorkflowReturn(
    runId: string,
    input: Pick<ExecutionRunAdmittedPendingInputV1, 'localId' | 'inputAdmissionReceipt' | 'actionRequestAttributionV1'>,
    answer: SessionInputReturnedAnswerV1 | undefined,
  ) {
    const run = this.runs.get(runId);
    const requester = input.actionRequestAttributionV1?.requester;
    const receipt = input.inputAdmissionReceipt ?? undefined;
    const work = receipt?.issuer === 'authenticatedMachine' ? receipt.startedWorkReturn : undefined;
    if (work?.kind !== 'workflow_run' || !run || work.sessionId !== run.sessionId
      || work.localId !== input.localId || !requester || this.readWorkerReturnRequester(run) !== requester.accountId) return undefined;
    // The origin already followed the starter chain. The authenticated Pending target keeps that admission across restarts.
    const starter = answer?.meantFor;
    const expected = starter?.kind === 'execution_run' && starter.sessionId === work.sessionId ? starter.runId : runId;
    if (work.starterRunId !== expected || !answer) return undefined;
    try {
      assertSessionInputStartedWorkReturnV1(answer, receipt);
    } catch {
      return undefined;
    }
    return answer;
  }

  private readWorkerReturnRequester(run: ExecutionRunState): string | undefined {
    return run.admittedAccountId === null ? undefined
      : run.admittedAccountId ?? resolveExecutionRunRequesterAccountId(run)
        ?? run.nativeRequester?.requester.accountId ?? run.launch?.actionRequestAttributionV1?.requester?.accountId;
  }

  /** A Run goes on with its own work after a helper reports. Another person's, an outside or a limited request to the helper keeps the helper's limit. */
  private readReturnPermissionCeiling(runId: string, input: RetainedExecutionRunWorkerUpdate, source: ExecutionRunState | undefined) {
    // A message to the helper may be admitted for more than the helper itself may do.
    const helper = source && input.causalPermissionAuthority
      ? narrowWorkAuthority(input.causalPermissionAuthority, source.permissionMode) : input.causalPermissionAuthority;
    const run = this.runs.get(runId);
    const asked = input.actionRequestAttributionV1;
    const started = run?.launch?.actionRequestAttributionV1;
    // Two requests from people Home can't name are the same person's only when they are the same request.
    if (!run || !source || source.launch?.workLimitedBySender || asked?.requester?.accountId !== started?.requester?.accountId
      || (asked?.fromAnotherPerson || started?.fromAnotherPerson) && asked?.requestRef !== started?.requestRef) {
      return helper?.admittedPermissionCeiling;
    }
    const own = readExecutionRunWorkAuthority(run, run.launch?.workPermissionAuthority);
    return isDeepStrictEqual(withWorkSource(own, helper?.sourceAuthority), own)
      ? own.admittedPermissionCeiling : helper?.admittedPermissionCeiling;
  }

  private async enqueueExecutionRunReturn(
    enqueue: NonNullable<NonNullable<ExecutionRunHostBridge['sessionInteractionHost']>['session']['enqueueSessionUserMessageWithDisposition']>,
    runId: string | undefined,
    requestedAction: PendingMessageRequestedActionV1,
    input: RetainedExecutionRunWorkerUpdate & Pick<WorkflowRunReturnOffer, 'promptUpdate'>,
    returnedAnswer: SessionInputReturnedAnswerV1 | undefined,
    source: ExecutionRunState | undefined,
  ): Promise<'accepted' | 'unavailable'> {
    const admission = buildTrustedHostSessionInputAdmissionV1(null, input.actionRequestAttributionV1,
      runId ? this.readReturnPermissionCeiling(runId, input, source) : input.causalPermissionAuthority?.admittedPermissionCeiling);
    const workflowSource = returnedAnswer?.startedWork?.kind === 'workflow_run' ? input.causalPermissionAuthority?.sourceAuthority : undefined;
    const sourceAuthority = workflowSource ? {
      mediatorPluginId: workflowSource.mediatorPluginId, sourceRef: workflowSource.sourceRef,
      sourceRevisionOrEpoch: workflowSource.sourceRevisionOrEpoch, remoteApprovalMaxScope: workflowSource.remoteApprovalMaxScope,
      ...(workflowSource.approvalProfileId === undefined ? {} : { approvalProfileId: workflowSource.approvalProfileId }),
    } : undefined;
    const result = await enqueue({
      localId: input.localId,
      text: renderWorkerUpdatePromptBlockV1(input.promptUpdate ?? input.update),
      meta: { happier: { kind: WORKER_UPDATE_META_KIND_V1, payload: input.update } },
      ...(runId ? { recipient: { kind: 'execution_run' as const, runId } } : {}),
      requestedAction,
      inputAdmission: returnedAnswer ? {
        ...admission, request: { ...admission.request, returnedAnswer, ...(sourceAuthority ? { sourceAuthority } : {}) },
      } : admission,
    });
    if (result.status === 'accepted' || result.status === 'alreadyAccepted') return 'accepted';
    logger.warn('[EXECUTION RUN] Exact return admission unavailable', { runId, code: result.code });
    return 'unavailable';
  }

  /**
   * A host that died, or could not store a Run's last row, left the Run's call open in the transcript.
   * The Session's next host sends the result; each ending keeps one row id, so a repeat changes nothing.
   */
  private async publishMissedResults(sessionId: string): Promise<void> {
    for (const run of [...this.runs.values()]) {
      if (run.sessionId !== sessionId || run.status === 'running' || !run.terminalOccurrenceId
        || !run.terminalOccurrenceId.startsWith(EXECUTION_RUN_HOST_LOSS_OCCURRENCE_PREFIX) && !isExecutionRunTranscriptCustodyError(run.error)
        || !shouldPublishExecutionRunTranscriptMarker(resolveExecutionRunIntentProfile(run.intent), {
          sessionId, launchOrigin: run.launch?.launchOrigin, intent: run.intent, promoted: run.promoted,
        })) continue;
      try {
        await this.sendAcp(this.parentProvider, buildRetainedExecutionRunTranscriptResult(run), { localId: run.terminalOccurrenceId });
      } catch {
        logger.warn('[EXECUTION RUN] Missed Run result publication unavailable', { runId: run.runId });
      }
    }
  }

  private async recoverWorkerUpdates(options?: Readonly<{
    missedResultsSessionId?: string;
    startedSessionSourceReconnected?: true;
    retiredSessionReturnStarter?: string;
  }>): Promise<void> {
    await this.workerUpdateAcknowledgements;
    if (options?.missedResultsSessionId) {
      await this.recoverRetainedRuns();
      await this.publishMissedResults(options.missedResultsSessionId);
    }
    if (!this.workerUpdateRecovery) {
      this.workerUpdateRecovery = readPendingExecutionRunWorkerUpdates(undefined, this.workerUpdates.values()).then(async (updates) => {
        const retainedIds = new Set(updates.map((update) => update.localId));
        for (const id of this.workerUpdates.keys()) {
          if (!retainedIds.has(id)) this.forgetWorkerUpdate(id);
        }
        for (const update of updates) {
          if (!this.workerUpdates.has(update.localId)) this.workerUpdates.set(update.localId, update);
          await this.publishWorkerUpdate(this.workerUpdates.get(update.localId) ?? update);
        }
      }).finally(() => {
        this.workerUpdateRecovery = null;
      });
    }
    await this.workerUpdateRecovery;
    if (options?.missedResultsSessionId || options?.startedSessionSourceReconnected) {
      await this.startedSessionReturns.recover();
    } else if (options?.retiredSessionReturnStarter) {
      await this.startedSessionReturns.recover(options.retiredSessionReturnStarter);
    }
    await this.workerUpdateAcknowledgements;
  }

  private forgetWorkerUpdate(localId: string): void {
    this.workerUpdates.delete(localId);
    this.takenWorkerUpdateWakes.delete(localId);
  }

  private async findWorkerUpdateWake(sessionId: string, allowWake?: (update: WorkerUpdateV1) => boolean): Promise<RetainedExecutionRunWorkerUpdate | undefined> {
    for (const input of this.workerUpdates.values()) {
      if (input.sessionId === sessionId && !input.parentRunId && !this.takenWorkerUpdateWakes.has(input.localId)
        && shouldWakeParentForExecutionRunUpdate(input) && allowWake?.(input.update) !== false
        && !await readExecutionRunWorkerUpdateSuccessor(input)) return input;
    }
    return undefined;
  }

  private projectWorkerUpdate(input: RetainedExecutionRunWorkerUpdate, returnedToSession = false):
    Extract<HostContextOnlySourceInput, { kind: 'worker_update' }> {
    const requestLocalId = input.update.meantFor ? undefined
      : readRetainedExecutionRunStarter(this.runs.get(input.update.workerId))?.requestLocalId;
    return {
      kind: 'worker_update', localId: input.localId, update: input.update,
      ...(requestLocalId ? { requestLocalId } : {}),
      ...(input.actionRequestAttributionV1 ? { actionRequestAttributionV1: input.actionRequestAttributionV1 } : {}),
      ...(input.causalPermissionAuthority ? { causalPermissionAuthority: input.causalPermissionAuthority } : {}),
      recheckAdmission: async (signal) => !await readExecutionRunWorkerUpdateSuccessor(input)
        && !signal.aborted && this.workerUpdates.get(input.localId) === input,
      acknowledgeAccepted: () => {
        this.workerUpdateAcknowledgements = this.workerUpdateAcknowledgements.then(async () => {
          if (this.workerUpdates.get(input.localId) !== input) return;
          if (await acknowledgeExecutionRunWorkerUpdate(input, returnedToSession)) this.forgetWorkerUpdate(input.localId);
        }).catch((error: unknown) => {
          logger.warn('[EXECUTION RUN] Failed to acknowledge parent worker update', {
            runId: input.update.workerId, error: error instanceof Error ? error.message : String(error),
          });
        });
      },
    };
  }

  async takeWorkerUpdate(sessionId: string, signal: AbortSignal, allowWake?: (update: WorkerUpdateV1) => boolean): Promise<Extract<HostContextOnlySourceInput, { kind: 'worker_update' }> | null> {
    await this.recoverWorkerUpdates();
    if (signal.aborted) return null;
    const pending = await this.findWorkerUpdateWake(sessionId, allowWake);
    if (!pending || this.takenWorkerUpdateWakes.has(pending.localId)) return null;
    this.takenWorkerUpdateWakes.add(pending.localId);
    if (!this.runs.has(pending.update.workerId)) await this.recoverRetainedRun(pending.update.workerId);
    if (signal.aborted) {
      this.takenWorkerUpdateWakes.delete(pending.localId);
      return null;
    }
    return this.projectWorkerUpdate(pending, true);
  }

  async prepareWorkerUpdates(sessionId: string, input: Readonly<{ signal: AbortSignal }>): Promise<readonly PreparedWorkerContextItem[]> {
    await this.recoverWorkerUpdates();
    if (input.signal.aborted) return [];
    const prepared: PreparedWorkerContextItem[] = [];
    for (const pending of this.workerUpdates.values()) {
      if (pending.sessionId !== sessionId || pending.parentRunId || await readExecutionRunWorkerUpdateSuccessor(pending)) continue;
      const source = this.projectWorkerUpdate(pending, true);
      prepared.push({ localId: pending.localId, update: pending.update,
        ...(pending.finishedAtMs === undefined ? {} : { finishedAtMs: pending.finishedAtMs }),
        recheckAdmission: source.recheckAdmission, acknowledgeAccepted: source.acknowledgeAccepted });
    }
    return prepared;
  }

  async waitForWorkerUpdateChange(sessionId: string, signal: AbortSignal, allowWake?: (update: WorkerUpdateV1) => boolean): Promise<boolean> {
    if (signal.aborted) return false;
    return new Promise<boolean>((resolve, reject) => {
      const finish = (changed: boolean) => {
        this.workerUpdateWaiters.delete(onChange);
        signal.removeEventListener('abort', onAbort);
        resolve(changed);
      };
      const onChange = (changedSessionId: string) => {
        if (changedSessionId !== sessionId) return;
        void this.findWorkerUpdateWake(sessionId, allowWake).then(update => { if (update) finish(true); }, onError);
      };
      const onAbort = () => finish(false);
      const onError = (error: unknown) => {
        this.workerUpdateWaiters.delete(onChange);
        signal.removeEventListener('abort', onAbort);
        reject(error);
      };
      this.workerUpdateWaiters.add(onChange);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) finish(false);
      void this.recoverWorkerUpdates().then(() => this.findWorkerUpdateWake(sessionId, allowWake))
        .then(update => { if (update) finish(true); }, onError);
    });
  }

  private async emitLifecycleHookEvent(params: Readonly<{
    eventId: ExecutionRunBridgeLifecycleHookEventIdV1;
    runId: string;
    payload: Record<string, unknown>;
  }>): Promise<void> {
    if (!this.happyHomeDir) return;

    const run = this.runs.get(params.runId);
    if (!run) return;
    if (run.sessionId === null) return;

    await emitBridgeLifecycleHookEventBestEffort({
      happyHomeDir: this.happyHomeDir,
      event: {
        eventId: params.eventId,
        scope: 'session',
        happySessionId: run.sessionId,
        backendTarget: buildBackendTargetKey(run.backendTarget),
        payload: params.payload,
      },
    });
  }

  /** A Run started by another Run's Agent takes that Run's selection. A side question continues the Session's own conversation. */
  private readAppliedParentSelectionReader(
    params: ExecutionRunManagerStartParams,
    useSessionIdentityIfUnavailable = false,
  ): ExecutionRunAppliedParentSelectionReader | undefined {
    const callingRunId = params.intent === 'side_question' ? undefined : params.workerUpdateParentRunId;
    if (callingRunId) return () => readExecutionRunAppliedChildSelection(this.runs.get(callingRunId));
    const host = this.sessionInteractionHost;
    const readApplied = host?.readAppliedChildSelection;
    const read: ExecutionRunAppliedParentSelectionReader | undefined = readApplied
      && (options => readApplied({ ...options, includeDirectTeamModel: true }));
    const { nativeRequester } = params;
    if (nativeRequester === undefined || nativeRequester?.requester.accountId === this.runtimeAccountId) {
      if (!useSessionIdentityIfUnavailable || !host || host.session.sessionId !== params.sessionId) return read;
      return async options => {
        const selection = await read?.(options) ?? { status: 'unavailable' as const };
        if (selection.status === 'applied') return selection;
        const backendTarget = resolveBackendTargetFromSessionMetadata(host.session.getMetadataSnapshot());
        return backendTarget ? { ...selection, backendTarget } : selection;
      };
    }
    if (!read) return;
    // Somebody else's Run takes nothing its person has no right to: no account, and no model that needs an account, a connection or a Team.
    return async options => {
      const selection = await read(options);
      if (selection.status !== 'applied') return selection;
      const { modelSelection, teamCredentialModel } = selection;
      return teamCredentialModel || (modelSelection && isSessionModelRefSourceBound(modelSelection))
        ? { status: 'applied', backendTarget: selection.backendTarget, modelId: null, connectedServices: null }
        : { ...selection, connectedServices: null };
    };
  }

  private readStartLimits(runId: string): AgentStartCallerLimitsV1 {
    return readExecutionRunStartLimits(this.runs.get(runId), this.sessionInteractionHost?.session.getMetadataSnapshot());
  }

  /** The same facts the Run's own tools use, for a daemon that carries out a start for its Agent. */
  readAgentStartParent(runId: string): Readonly<{ selection: ExecutionRunAppliedParentSelection; limits: AgentStartCallerLimitsV1 }> | null {
    const run = this.runs.get(runId);
    return run ? { selection: readExecutionRunAppliedChildSelection(run), limits: this.readStartLimits(runId) } : null;
  }

  async readAppliedRunSelection(sessionId: string, signal?: AbortSignal): Promise<ExecutionRunAppliedParentSelection> {
    const host = this.sessionInteractionHost;
    const applied = host?.session.sessionId === sessionId
      ? await host.readAppliedChildSelection?.({ waitForReady: true, signal, includeDirectTeamModel: true }) : undefined;
    return applied ?? { status: 'unavailable' };
  }

  async start(params: ExecutionRunIngressStartParams & Readonly<{ requestedBy?: ExecutionRunRequestedBy }>, startCaller?: ExecutionRunStartCaller): Promise<ExecutionRunStartResult> {
    const requestedBy = params.requestedBy ?? params.actionRequestAttributionV1 ?? 'not_named';
    return await this.startWithRetainedRuntime({ ...params, requestedBy }, undefined, undefined, startCaller);
  }

  private readDetachedTranscriptPublisher(
    run: ExecutionRunState,
    profile?: ExecutionRunIntentProfile,
    launch?: ExecutionRunProjectLaunchContext,
  ): import('./executionRunTranscriptPublisher').DetachedExecutionRunTranscriptPublisher | undefined {
    if (run.sessionId !== null) return undefined;
    const existing = this.detachedTranscriptPublishers.get(run.runId);
    if (existing) return existing;
    const admittedProfile = profile ?? resolveExecutionRunIntentProfileFromCatalog(
      this.readRunProfileCatalog(run.runId), run.intent, run.profileId, run.profileSourceCustody,
    );
    if (!resolveExecutionRunPageOutput(admittedProfile, run).journalsDetached) return undefined;
    const publish = createDetachedExecutionRunTranscriptPublisher(run.runId, run.sidechainId, {
      run, launch, installedAccountId: this.runtimeAccountId, onTranscriptChanged: this.onDetachedRunTranscriptChanged,
    });
    this.detachedTranscriptPublishers.set(run.runId, publish);
    return publish;
  }

  private readRunTranscriptPublisher(runId: string): ExecutionRunTranscriptPublisher {
    const run = this.runs.get(runId);
    return (run && this.readDetachedTranscriptPublisher(run)) ?? this.sendAcp;
  }

  /** The Run's store, created once; a start binds the store its launch already registered into. */
  private readRunTranscriptSecrets(runId: string, startStore?: Map<string, number>): Map<string, number> {
    let secrets = this.runTranscriptSecrets.get(runId);
    if (!secrets) {
      secrets = startStore ?? new Map<string, number>();
      this.runTranscriptSecrets.set(runId, secrets);
    }
    return secrets;
  }

  private async startWithRetainedRuntime(
    params: ExecutionRunRequestedStartParams,
    retained?: Readonly<{ runId: string; controller: ExecutionRunBackendController; newRound: boolean;
      stopBorrowedTurn: NonNullable<ExecutionRunHostRuntime['stopBorrowedTurn']> }>,
    capturedAccountSource?: Pick<ExecutionRunRuntimeCreateOptions, 'resolveAccountSettingsSnapshot'>,
    startCaller?: ExecutionRunStartCaller,
  ): Promise<ExecutionRunStartResult> {
    // The Run id exists only once Start allocates it; its launch registers into this store first.
    const secrets = retained ? this.readRunTranscriptSecrets(retained.runId) : new Map<string, number>();
    return await runInExecutionRunTranscriptSecretScope(secrets, () => (
      this.startInRunSecretScope(secrets, params, retained, capturedAccountSource, startCaller)));
  }

  private async startInRunSecretScope(
    secrets: Map<string, number>,
    requested: ExecutionRunRequestedStartParams,
    retained?: Parameters<ExecutionRunHostBridge['startWithRetainedRuntime']>[1],
    capturedAccountSource?: Pick<ExecutionRunRuntimeCreateOptions, 'resolveAccountSettingsSnapshot'>,
    startCaller?: ExecutionRunStartCaller,
  ): Promise<ExecutionRunStartResult> {
    const { requestedBy, presetSecretReferences, ...ingress } = requested;
    const appliedSessionSelection = startCaller?.appliedSessionSelection;
    const leadSession = this.sessionInteractionHost?.session;
    const inheritsSessionPreference = startCaller?.directLeadSessionCaller
      && leadSession?.sessionId === ingress.sessionId;
    const carriedUsageLimitRecoveryPreference = startCaller?.parentUsageLimitRecoveryPreference;
    const parentUsageLimitRecoveryPreference = carriedUsageLimitRecoveryPreference === undefined && inheritsSessionPreference
      ? leadSession?.readAdmittedUsageLimitRecoveryPreference?.() : carriedUsageLimitRecoveryPreference ?? undefined;
    const admitsOwnUsageLimitRecoveryPreference = !retained && !ingress.resumeHandle && carriedUsageLimitRecoveryPreference === undefined;
    const launchIngress = ingress.projectLaunchContext?.ingress;
    const workflow = readClaimedWorkflowBootstrap(launchIngress, ingress.workflowRunId) ?? launchIngress?.requesterSessionBootstrap;
    const heldRun = workflow?.credentials.heldWorkflowRun;
    const pressedRun = workflow?.credentials.pressedWorkflowRun;
    let broughtContent: ExecutionRunBackendStartContext['broughtContent'];
    let environments: Parameters<typeof selectRunStartEnvironmentV1>[0];
    let workflowPreset: RunStartEnvironmentV1['launchProfile'];
    let startContentOmissions: ExecutionRunState['startContentOmissions'];
    if (ingress.sessionId === null && workflow && heldRun && heldRun.runId === ingress.workflowRunId) {
      broughtContent = readWorkflowStepStartContentV1(heldRun.birth.signIns, ingress.workflowObservationSink?.invocationPath);
      startContentOmissions = heldRun.birth.signIns?.startContentOmissions;
      if (ingress.launchProfileId) workflowPreset = readWorkflowRunLaunchProfileV1(heldRun.birth, ingress.launchProfileId) ?? undefined;
      if (typeof heldRun.birth.signIns?.startEnvironments === 'string') {
        const installation = await readInstallationIdentityIfExists();
        if (!workflow.homeServerIdentityId || !installation || installation.installationId !== workflow.attribution.installationId) {
          throw markExecutionRunStartPreparationFailure(createExecutionRunCodedError('credential_scope_denied',
            'The Workflow start values are unavailable on this installation'), 'execution_run_profile_preparation_failed');
        }
        environments = await readHeldWorkflowStartEnvironments({
          sealedContent: heldRun.birth.signIns.startEnvironments, homeId: workflow.homeServerIdentityId,
          accountId: workflow.attribution.accountId, runId: heldRun.runId, installation,
        }).catch((error: unknown) => { throw markExecutionRunStartPreparationFailure(error, 'execution_run_profile_preparation_failed'); });
      }
    } else if (ingress.sessionId === null && pressedRun && pressedRun.runId === ingress.workflowRunId) {
      broughtContent = readWorkflowStepStartContentV1(pressedRun.signIns, ingress.workflowObservationSink?.invocationPath);
      environments = pressedRun.signIns?.startEnvironments;
      startContentOmissions = pressedRun.signIns?.startContentOmissions;
    } else if (ingress.sessionId === null) {
      const authorization = ingress.requesterExecutionAuthorization ?? readRunRequesterAuthorization(launchIngress);
      const signIns = readRequesterAccountActionContext(authorization)?.runSignIns ?? readScopedRunSignIns(authorization);
      environments = signIns?.startEnvironments;
      if (signIns?.startContent?.kind === 'direct') broughtContent = signIns.startContent.content;
      startContentOmissions = signIns?.startContentOmissions;
    } else if (startCaller?.heldCrewStart) {
      broughtContent = startCaller.heldCrewStart.content;
      startContentOmissions = startCaller.heldCrewStart.omissions;
    } else if (startCaller?.heldStartEnvironment) {
      environments = [startCaller.heldStartEnvironment];
    }
    const heldCrewEnvironment = startCaller?.heldCrewStart?.environment;
    const selectedEnvironment = heldCrewEnvironment ? undefined : selectRunStartEnvironmentV1(environments, {
      profileId: ingress.launchProfileId, secretReferenceOverlay: ingress.secretReferenceOverlay,
    });
    const broughtEnvironment: RunStartEnvironmentV1 | undefined = heldCrewEnvironment ?? selectedEnvironment;
    const broughtPreset = broughtEnvironment?.launchProfile ?? workflowPreset ?? startCaller?.heldWorkflowPreset;
    const requester = resolveExecutionRunRequester(requestedBy);
    const request: ExecutionRunIngressStartParams = { ...ingress,
      ...(presetSecretReferences ? { secretReferenceOverlay: { v: 1, bindings: {
        ...Object.fromEntries(Object.entries(presetSecretReferences).map(([name, ref]) => [name, { ref }])),
        ...ingress.secretReferenceOverlay?.bindings } } } : {}), ...(requester ? { actionRequestAttributionV1: requester } : {}) };
    // It would answer with the Session's own Agent sign-in and conversation.
    if (isSideQuestionForAnotherAccount({ ...request, executionAuthorization: request.requesterExecutionAuthorization }, this.runtimeAccountId)) {
      throw markExecutionRunStartPreparationFailure(createExecutionRunCodedError(SIDE_QUESTION_RUNNER_UNAVAILABLE.errorCode,
        SIDE_QUESTION_RUNNER_UNAVAILABLE.error), 'execution_run_profile_preparation_failed');
    }
    if (request.intent === 'voice_agent') request.signal?.throwIfAborted();
    const accountSnapshotResolver = capturedAccountSource
      ? capturedAccountSource.resolveAccountSettingsSnapshot
      : this.bindInvocationAccountSettingsSnapshot(request.projectLaunchContext?.ingress);
    const invocationAccountIsBound = this.resolveAccountSettingsSnapshot?.forInvocation !== undefined;
    const captureAccount = !retained && request.sessionId === null ? accountSnapshotResolver?.captureForDetachedRun : undefined;
    let admittedAccount: Awaited<ReturnType<NonNullable<typeof captureAccount>>> | undefined;
    let daemonAdmission: Promise<void> | undefined;
    let startingRunId: string | undefined;
    const settleWorker = (runId: string) => {
      if (startingRunId !== runId) return;
      startingRunId = undefined;
      void this.settleStart?.({ runId, sessionId: request.sessionId }).catch(() => {
        logger.warnLocalFile('[EXECUTION RUN] Could not settle daemon start count', { runId });
      });
    };
    const admitDaemonStart = this.admitStart;
    const admitStart = admitDaemonStart || captureAccount ? async (runId?: string, workerParams: ExecutionRunIngressStartParams = request) => {
      // A deferred Run waits for input from its Session. It cannot occupy the
      // start count while its lead is still preparing the input.
      const launchesWithInput = !retained && workerParams.initialInput?.kind !== 'deferred_session_pending'
        && workerParams.intent !== 'voice_agent'
        && (workerParams.runClass === 'bounded' || Boolean(workerParams.instructions?.trim()));
      if (runId && launchesWithInput && admitDaemonStart && this.settleStart) {
        if (captureAccount) admittedAccount ??= await captureAccount(request.signal);
        await (daemonAdmission ??= (async () => {
          try {
            await admitDaemonStart({ runId, sessionId: request.sessionId,
              poolWorkerStart: workerParams.resumeHandle ? undefined : workerParams.poolWorkerStart });
            startingRunId = runId;
          } catch (error) {
            // A broken control response can follow daemon receipt before the
            // host had permission to launch. Retire that unused start key.
            if (error instanceof Error && 'code' in error && error.code === 'daemon_admission_unavailable') {
              startingRunId = runId;
              settleWorker(runId);
            }
            throw error;
          }
        })());
      } else {
        await (daemonAdmission ??= admitDaemonStart?.() ?? Promise.resolve());
        if (captureAccount) admittedAccount ??= await captureAccount(request.signal);
      }
      return admittedAccount?.authorization;
    } : undefined;
    let params: ExecutionRunManagerStartParams;
    let recoveredRunId: string | undefined;
    const task = readExecutionRunBackgroundTaskIdV1(request);
    const usesBackgroundTaskRunner = task !== undefined && task !== 'memory_hints';
    if (!retained && usesBackgroundTaskRunner) {
      const requestId = request.actionRequestId?.trim();
      if (requestId) {
        const runId = deriveExecutionRunIdFromActionRequestId(requestId);
        await this.recoverRetainedRun(runId);
        recoveredRunId = runId;
        const existing = this.runs.get(runId);
        if (existing) {
          if (!this.isRunInRequestScope(existing, request.sessionId, request.requesterWorkAttributionV1)) {
            throw createExecutionRunCodedError('execution_run_not_found', 'The requested Run is unavailable.');
          }
          return projectExistingExecutionRunStartResult(existing);
        }
      }
      try {
        const authorization = await admitStart?.();
        params = await this.prepareBackgroundTaskStart(task, request, admittedAccount?.read ?? accountSnapshotResolver,
          request.requesterExecutionAuthorization ?? authorization, startCaller);
      } catch (error) {
        await admittedAccount?.release().catch(() => {});
        throw markExecutionRunStartPreparationFailure(error, 'execution_run_profile_preparation_failed');
      }
    } else {
      if (!request.backendTarget) throw createExecutionRunCodedError('target_unavailable', 'The Run requires an Agent target');
      params = { ...request, backendTarget: request.backendTarget };
    }
    if (retained) await this.recoverRetainedRun(retained.runId);
    params = { ...params, usageLimitRecoveryPreference: retained
      ? this.runs.get(retained.runId)?.launch?.usageLimitRecoveryPreference : parentUsageLimitRecoveryPreference };
    this.ensurePermissionResponseTargetHandlerRegistered();
    const resolution = await this.resolveExecutionRunProfileCatalog(params.backendTarget, retained?.runId, false,
      params.runnerAgentTarget, params.nativeRequester, params.secretReferenceOverlay,
      readExecutionRunScmRequesterAccountId(params)).catch(async (error: unknown) => {
      await admittedAccount?.release().catch(() => {});
      throw markExecutionRunStartPreparationFailure(error, 'execution_run_contribution_snapshot_unavailable');
    });
    let nativeSandbox: ExecutionRunRuntimeCreateOptions['nativeSandbox'] = params.nativeSandbox;
    const runtimeSnapshot = retained ? {
      createRuntime: (options: ExecutionRunRuntimeCreateOptions) => {
        const controller = retained.controller;
        const custody = controller.delegatedTurn;
        if (!custody || !controller.runtimeId) throw createExecutionRunCodedError('execution_run_not_allowed', 'The retained reviewer is unavailable');
        const readInstructions = retained.newRound ? this.bindReviewProjectInstructionRead(
          options.runId ? this.runs.get(options.runId) : undefined, options.cwd ?? params.cwd ?? this.cwd,
          params.projectLaunchContext, accountSnapshotResolver) : undefined;
        return borrowExecutionRunRuntimeTurn(controller.backend, controller.runtimeId, () => (
          this.controllers.get(retained.runId) === controller && controller.delegatedTurn === custody && !controller.cancelled
        ), async delivery => {
          const authorized = await this.authorizeRunProviderEffect(retained.runId);
          if (!authorized.ok) throw createExecutionRunCodedError(authorized.errorCode, authorized.error);
          const withdrawn = delivery === 'newTurn' ? await this.readRunAccessWithdrawal(retained.runId) : null;
          if (withdrawn) throw withdrawn;
        }, retained.stopBorrowedTurn, readInstructions);
      },
      releaseOwner: async () => { await resolution.release?.(); },
    } : this.bindExecutionRunRuntimeSnapshot(captureAccount ? {
      ...resolution,
      releaseAccountSnapshot: async () => { await admittedAccount?.release(); },
    } : resolution, options => {
      const projectLaunchContext = bindRetainedRunProjectLaunch(params.projectLaunchContext, admittedAccount?.authorization);
      return this.createExecutionRunRuntime({ ...options, nativeSandbox,
        broughtPreset,
        ...(params.reviewVerification ? { reviewVerification: params.reviewVerification } : {}),
        resolveAccountSettingsSnapshot: admittedAccount?.read ?? accountSnapshotResolver,
        ...(params.projectSetupOperation && !projectLaunchContext?.forRunLifetime ? { projectSetupOperation: params.projectSetupOperation } : {}),
        ...(projectLaunchContext ? { projectLaunchContext } : {}) });
    });
    let nativeStart: Parameters<typeof startExecutionRun>[0]['nativeStart'];
    let detachedUsageLimitRecoveryContext: ManagedSessionDefaultsContext | undefined;
    try {
      let connectedServicesDefaultWarning: ExecutionRunState['connectedServicesDefaultWarning'];
      if (params.intent === 'voice_agent') params.signal?.throwIfAborted();
      if (params.sessionId === null) {
        const homeIntent = params.cwd !== undefined && isHomeDirPath(params.cwd) ? params.cwd : undefined;
        const launch = params.projectLaunchContext;
        let native: ExecutionRunNativeOperation | undefined;
        const folderNamed = params.cwd !== undefined;
        if (launch?.prepareNativeOperation) {
          const identity = resolveExecutionRunStartIdentity(params);
          if (identity.requestBoundRunId) {
            if (!retained && identity.requestBoundRunId !== recoveredRunId) {
              await this.recoverRetainedRun(identity.requestBoundRunId);
              recoveredRunId = identity.requestBoundRunId;
            }
            const existing = this.runs.get(identity.requestBoundRunId);
            if (existing) return projectExistingExecutionRunStartResult(existing);
          }
          nativeStart = { identity, operation: launch.prepareNativeOperation(
            params.cwd ?? this.cwd, params.signal ?? new AbortController().signal, identity.runId) };
          native = await nativeStart.operation;
        }
        // Profiles and the Run use the same folder selected for the requester's native identity.
        if (homeIntent !== undefined) {
          const memberHome = native?.memberIdentity?.home;
          const environment = memberHome ? { HOME: memberHome, USERPROFILE: memberHome } : undefined;
          params = { ...params, cwd: expandHomeDirPath(homeIntent, environment) };
        } else if (nativeStart && !folderNamed) {
          params = { ...params, cwd: native?.memberIdentity ? native.workingDirectory : this.cwd };
        }
        // Profiles read the named folder before the Agent launches, so the launch owner's
        // decision whether the member's OS user can enter it comes first.
        if (folderNamed && native?.memberIdentity) {
          await admitAgentIsolationLaunchForHost({ context: native.agentIsolation, requesterIdentity: native.requesterIdentity,
            cwd: params.cwd, agentLaunchKind: 'exec', signal: native.signal });
        }
      }
      const roleSessionMetadata = this.sessionInteractionHost?.session.getMetadataSnapshot();
      // A Run may use what its Session's tool list and its own list both allow.
      if (params.sessionId !== null && roleSessionMetadata?.unlistedTools === 'deny') {
        params = limitAgentStartToCallerV1(params, 'execution_run', { callerLimits: { onlyTools: roleSessionMetadata.allowedTools ?? [] } });
      }
      if (!retained && !params.resumeHandle) {
        if (params.sessionId !== null) {
          if (params.approvalProfileId === undefined) params = { ...params,
            approvalProfileId: roleSessionMetadata?.approvalProfileId ?? null,
            approvalProfileTeamOrGroupDerived: roleSessionMetadata?.approvalProfileTeamOrGroupDerived === true,
          };
          nativeSandbox = roleSessionMetadata?.nativeSandbox;
        }
        const detached = params.sessionId === null;
        if (detached || params.childSelection === 'agentDefault') {
          const machineMetadata = detached ? this.readMachineMetadataSnapshot?.() : undefined;
          const openedMachineMetadata = machineMetadata?.status === 'ready' ? machineMetadata.metadata : undefined;
          const agent = detached ? resolution.engineRegistry?.contributions.agentDefinitionsById
            .get(resolveExecutionRunRuntimeBackendId(params.backendTarget)) : undefined;
          const agentSandboxContext = detached ? {
            machineIsolation: readMachineIsolationV1(openedMachineMetadata),
            machineIsolationPolicy: readMachineIsolationPolicyV1(openedMachineMetadata ?? {}),
            nativeSandboxAvailable: readAgentNativeSandboxCapabilities(agent?.richDefinition?.definition)?.off === true,
          } : undefined;
          const defaults = await resolveDetachedRunManagedDefaults(params, {
            machineId: this.machineId, agentSandbox: agentSandboxContext, engineRegistry: resolution.engineRegistry,
            usesBackgroundTaskRunner,
            sessionProjectKey: detached ? undefined : this.sessionInteractionHost?.session.getProjectKey?.(),
          }).catch((error: unknown) => {
            throw markExecutionRunStartPreparationFailure(error, 'execution_run_profile_preparation_failed');
          });
          const managedDefaults = defaults && 'quietReport' in defaults ? defaults : undefined;
          // Workflow starts use the recovery behavior carried with the work.
          if (detached && !params.workflowRunId && !heldRun && admitsOwnUsageLimitRecoveryPreference) {
            detachedUsageLimitRecoveryContext = defaults && 'leveledSettingsContext' in defaults
              ? defaults.leveledSettingsContext : undefined;
            // The loaded places can lack the person's own choice, which the start then brings in its settings.
            const lacksOwnChoices = params.accountSettings && !detachedUsageLimitRecoveryContext?.memberDefaults?.settings;
            if (defaults === null || params.retainedProjectContext || lacksOwnChoices) {
              const recoveryContext: ManagedSessionDefaultsContext = detachedUsageLimitRecoveryContext ?? {
                policyDefaults: getOrganizationPolicySessionDefaults(configuration.organizationPolicy),
              };
              detachedUsageLimitRecoveryContext = recoveryContext;
              let rawAccountSettings = params.accountSettings ?? undefined;
              if (!rawAccountSettings && accountSnapshotResolver) {
                const admittedAuthorization = await admitStart?.();
                const authorization = params.requesterExecutionAuthorization ?? admittedAuthorization
                  ?? readRunRequesterAuthorization(launchIngress);
                const requesterAccountId = authorization?.binding.accountId ?? launchIngress?.machineAdmission?.actorAccountId
                  ?? params.requesterWorkAttributionV1?.accountId;
                const readRequester = admittedAccount?.read ?? (invocationAccountIsBound
                  || requesterAccountId === undefined || requesterAccountId === this.runtimeAccountId
                  ? accountSnapshotResolver : undefined);
                rawAccountSettings = (await readRequester?.({ signal: params.signal }))?.rawSettings;
                if (readRequester && !rawAccountSettings) detachedUsageLimitRecoveryContext = {
                  ...recoveryContext, readFailures: { ...recoveryContext.readFailures, member: {
                    ok: false, errorCode: 'requester_account_context_unavailable', error: 'requester_account_context_unavailable',
                  } },
                };
              }
              if (rawAccountSettings) {
                detachedUsageLimitRecoveryContext = { ...recoveryContext,
                  memberDefaults: { settings: projectStoredAccountLeveledSettingsV1(rawAccountSettings) },
                };
              }
            }
          }
          if (managedDefaults) {
            connectedServicesDefaultWarning = managedDefaults.connectedServicesDefaultWarning;
            params = { ...params,
              childSelection: managedDefaults.childSelection,
              prepareAgentAccountSettings: managedDefaults.prepareAgentAccountSettings,
              ...(detached ? {
                // An attached Run reads its own in its lead's Project, when it starts.
                tellLeadWhenQuietAfterMs: params.tellLeadWhenQuietAfterMs !== undefined ? params.tellLeadWhenQuietAfterMs
                  : managedDefaults.quietReport.status === 'available' ? readAdmittedHelperQuietInterval(managedDefaults.quietReport) : undefined,
                ...(params.tellLeadWhenQuietAfterMs === undefined && managedDefaults.quietReport.source !== 'default'
                  ? { quietReport: managedDefaults.quietReport } : {}),
                approvalProfileId: managedDefaults.approvalProfileId,
                approvalProfileTeamOrGroupDerived: managedDefaults.approvalProfileTeamOrGroupDerived
                  || params.approvalProfileId !== undefined && params.approvalProfileTeamOrGroupDerived === true,
                // Native Runs keep their permission vocabulary across Session defaults, especially no_tools.
                permissionMode: usesBackgroundTaskRunner || params.permissionMode === 'no_tools' || !managedDefaults.permissionMode
                  ? params.permissionMode : executionRunPermissionModeFromSessionModeV1(managedDefaults.permissionMode),
              } : {}),
              connectedServices: managedDefaults.connectedServices,
              ...(!usesBackgroundTaskRunner || managedDefaults.teamCredentialModel?.deliveryMode === 'brokered' ? {
                teamCredentialModel: managedDefaults.teamCredentialModel,
                modelSelection: managedDefaults.modelSelection
                  ?? (!detached && !managedDefaults.teamCredentialModel ? null : undefined),
                modelId: managedDefaults.modelSelection?.modelId,
              } : {}),
            };
          } else if (defaults?.connectedServices !== undefined) {
            params = { ...params, connectedServices: defaults.connectedServices };
          }
          if (agentSandboxContext) {
            const agentSandbox = managedDefaults?.agentSandbox ?? resolveManagedAgentSandbox({
              ...agentSandboxContext, explicitAgentSandbox: params.nativeSandbox,
            });
            if (agentSandbox.availability?.status === 'unavailable') {
              throw markExecutionRunStartPreparationFailure(Object.assign(
                createExecutionRunCodedError('target_unavailable', 'Agent native sandbox is unavailable'), {
                  details: { issues: [{ code: agentSandbox.availability.reason, path: ['configuration', 'nativeSandbox'] }] },
                }), 'execution_run_profile_preparation_failed');
            }
            nativeSandbox = agentSandbox.value;
          }
        }
      }
      params = { ...params, nativeSandbox, roleSessionMetadata,
        ...(resolution.readNativeOfferedModel ? { readNativeOfferedModel: resolution.readNativeOfferedModel } : {}) };
      let summarySelection: ResolvedExecutionRunChildSelection | undefined;
      try {
        if (params.intent === 'scm_diff_summary' && params.sessionId !== null && !params.workflowRunId) {
          const input = ExecutionRunScmDiffSummaryInputV1Schema.parse(params.intentInput ?? {});
          const lifecycle = crewRowNamesOwnSelection(params) ? 'independent' : 'attached';
          const parentRead = executionRunChildSelectionParentRead({ ...params, lifecycle });
          const parent = parentRead !== 'none'
            ? await Promise.resolve().then(() => this.readAppliedParentSelectionReader(params)?.({
              waitForReady: parentRead === 'required', ...(params.signal ? { signal: params.signal } : {}),
              ...(isExecutionRunNativeAutomaticModelSelection(params.modelSelection) ? { accountOnly: true as const } : {}),
            }))
              .catch(() => ({ status: 'unavailable' as const })) ?? { status: 'unavailable' as const }
            : { status: 'unavailable' as const };
          if (parent.status === 'applied'
            && params.modelId === undefined && params.modelSelection === undefined && params.teamCredentialModel === undefined
            && params.childSelection === undefined && !params.profileId && params.connectedServices === undefined
            && !params.connectedServicesDefaultServiceIds?.length
            && !readExecutionRunAppliedParentModelId(parent) && input.modelSelector?.backendTargetKey
            && !areExecutionRunBackendTargetsEqual(input.modelSelector.backendTargetKey, params.backendTarget)) {
            // The SCM owner must admit another default Agent through the Action
            // gate; a profile input cannot change the already admitted target.
            throw createExecutionRunCodedError('execution_run_parent_selection_unavailable',
              EXECUTION_RUN_PARENT_SELECTION_UNAVAILABLE_MESSAGE);
          }
          const needsDefaultRoute = params.childSelection === 'agentDefault';
          const accountSettings = params.accountSettings ?? (needsDefaultRoute ? await this.resolveAccountSettings?.() : undefined);
          const selectionTarget = params.runnerAgentTarget ?? params.backendTarget;
          const agentDefaultSelection = needsDefaultRoute
            ? resolveExecutionRunAgentDefaultSelection({ backendTarget: selectionTarget, accountSettings }) : null;
          summarySelection = resolveExecutionRunChildSelection({
            backendTarget: selectionTarget, lifecycle, parent,
            ...(resolution.engineRegistry ? {
              agentCatalogEntry: resolution.engineRegistry.contributions.agentDefinitionsById
                .get(resolveExecutionRunRuntimeBackendId(selectionTarget))?.catalogEntry ?? null,
              providerRegistry: resolution.engineRegistry.contributions,
            } : {}),
            modelId: params.modelId, modelSelection: params.modelSelection,
            teamCredentialModel: params.teamCredentialModel, connectedServices: params.connectedServices,
            connectedServicesDefaultServiceIds: params.connectedServicesDefaultServiceIds,
            childSelection: params.childSelection, agentDefaultSelection,
          });
          const { selectionSource: _source, inheritedFromDifferentAgent: _differentAgent,
            providerConnectedServices: _providerCandidates, ...selectionInputs } = summarySelection;
          params = { ...params, ...selectionInputs, ...(accountSettings ? { accountSettings } : {}) };
        }
      } catch (error) {
        throw markExecutionRunStartPreparationFailure(error, 'execution_run_profile_preparation_failed');
      }
      const cwd = params.cwd ?? this.cwd;
      let reviewedFingerprint: Awaited<ReturnType<typeof readWorktreeChangeFingerprint>> | undefined;
      if (params.intent === 'review') {
        const intentInput = params.intentInput && typeof params.intentInput === 'object' && !Array.isArray(params.intentInput)
          ? params.intentInput as Readonly<Record<string, unknown>> : {};
        // Comparison selectors need the profile's captured source before deciding
        // whether pending worktree bytes are relevant. Ordinary mutable starts
        // can read preferences and their worktree concurrently.
        const [accountSettings, fingerprint] = await Promise.all([
          params.accountSettings ?? this.resolveAccountSettings?.(),
          typeof intentInput.comparisonId === 'string' ? undefined : readWorktreeChangeFingerprint(cwd),
        ]);
        reviewedFingerprint = fingerprint;
        params = { ...params, ...(accountSettings ? { accountSettings } : {}) };
      }
      let preparedParams = await prepareExecutionRunManagerStartParams(
        params,
        cwd,
        resolution.profileCatalog,
        {
          engineRegistry: resolution.engineRegistry,
          hasExplicitReviewRunnerBinding: hasExplicitReviewRunnerBindingV1(request),
          ...(params.intent === 'voice_agent'
            ? { replaySummaryExecution: this.prepareVoiceReplaySummaryExecution(params, accountSnapshotResolver) }
            : {}),
        },
      ).catch((error: unknown) => {
        throw markExecutionRunStartPreparationFailure(error, 'execution_run_profile_preparation_failed');
      });
      if (params.intent === 'review') {
        const input = preparedParams.intentInput && typeof preparedParams.intentInput === 'object' && !Array.isArray(preparedParams.intentInput)
          ? preparedParams.intentInput as Readonly<Record<string, unknown>> : {};
        const source = input.source && typeof input.source === 'object' && !Array.isArray(input.source)
          ? input.source as Readonly<Record<string, unknown>> : {};
        const immutable = typeof input.comparisonId === 'string'
          && (source.kind === 'commit' || source.kind === 'revisionRange' || source.kind === 'branch' || source.kind === 'pullRequest');
        const fingerprint = immutable ? undefined : reviewedFingerprint ?? await readWorktreeChangeFingerprint(cwd);
        preparedParams = { ...preparedParams, intentInput: { ...input,
          reviewedFingerprint: fingerprint?.kind === 'available' ? fingerprint.fingerprint : null } };
      }
      if (params.reviewNarration) {
        const input = preparedParams.intentInput && typeof preparedParams.intentInput === 'object' && !Array.isArray(preparedParams.intentInput)
          ? preparedParams.intentInput as Readonly<Record<string, unknown>> : {};
        preparedParams = { ...preparedParams, intentInput: { ...input, reviewNarration: params.reviewNarration } };
      }
      const notifyParentOnCompletion = resolveExecutionRunNotifyParent(preparedParams);
      const { runReportPolicy: _callerReportPolicy, ...runParams } = preparedParams;
      preparedParams = { ...runParams, notifyParentOnCompletion,
        // Later inputs carry the Run's permission too, and a Run without any tool may not act by itself.
        ...(runParams.unlistedTools === 'deny' && !runParams.allowedTools?.length && runParams.permissionMode !== 'no_tools'
          ? { permissionMode: 'read_only' } : {}) };
      if (preparedParams.sessionId !== null && notifyParentOnCompletion) {
        if (this.resolveRunReportPolicy) {
          // A failed fresh read cannot inherit a predecessor default.
          preparedParams = { ...preparedParams, runReportPolicy: FollowPolicyV1Schema.parse(await this.resolveRunReportPolicy(params.signal)) };
        } else {
          // A Session host without Account preference access uses the built-in report policy.
          preparedParams = { ...preparedParams, runReportPolicy: DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1.runReportPolicy };
        }
      }
      const { secretReferenceOverlay, requiredMachineSecretNames } = preparedParams;
      let runInteractionStore = preparedParams.getPermissionRequestStore?.() ?? null;
      const startsDetachedInput = preparedParams.sessionId === null
        && preparedParams.initialInput?.kind !== 'deferred_session_pending';
      if (startsDetachedInput && !preparedParams.workflowRunId) {
        const localInputId = preparedParams.localInputId ?? randomUUID();
        preparedParams = { ...preparedParams, localInputId };
      }
      const preparedProfile = resolveExecutionRunIntentProfileFromCatalog(resolution.profileCatalog,
        preparedParams.intent, preparedParams.profileId, preparedParams.profileSourceCustody);
      const finalizeStartParamsForRuntime: Parameters<typeof startExecutionRun>[0]['finalizeStartParamsForRuntime'] =
        preparedProfile.finalizeStartParams ? async (current, prepareRuntime, runId) => {
          const resolveMaxInputUnicodeCharacters = async () => {
            const runtime = prepareRuntime();
            let maxInputUnicodeCharacters = await runtime.prepareInputBudget?.();
            if (maxInputUnicodeCharacters !== undefined && current.sessionId !== null && runtime.interaction) {
              const sessionRunContext = this.readRetainedRunSessionPromptContext(runId);
              const provenance = buildTrustedHostSessionInputAdmissionV1(null).provenance;
              // The first generated input carries the Run context. Its exact
              // envelope bounds this same Run's multipart plan; later parts omit
              // that context and retain the same fixed host provenance.
              const reservation = readRetainedExecutionRunInputTextReservation({
                provenanceBlock: renderSessionInputContextBlockV1({ provenance }),
                ...(sessionRunContext ? { sessionRunContext } : {}) });
              maxInputUnicodeCharacters = Math.max(0, maxInputUnicodeCharacters - reservation);
            }
            return maxInputUnicodeCharacters;
          };
          const patch = await preparedProfile.finalizeStartParams?.({ sessionId: current.sessionId,
            request: omitExecutionRunRoleCompositionContext(current) as unknown as ExecutionRunStartRequest,
            cwd: current.cwd ?? this.cwd,
            resolveMaxInputUnicodeCharacters });
          return { ...current, ...patch };
        } : undefined;
      const started = await startExecutionRun({
        admitStart: admitStart ? runId => admitStart(runId, preparedParams) : undefined,
        onUncreatedRunStartEnded: settleWorker,
        saveAndTakeTask: startCaller?.saveAndTakeTask,
        runtimeAccountId: this.runtimeAccountId,
        readDetachedTranscriptPublisher: this.readDetachedTranscriptPublisher.bind(this),
        requestedByOwner: requestedBy === 'account_owner',
        recoverRetainedRun: retained ? undefined : async runId => {
          if (runId !== recoveredRunId) await this.recoverRetainedRun(runId);
        },
        params: preparedParams,
        hostWorkingDirectory: this.cwd,
        nativeStart,
        authoredInstructions: ingress.instructions,
        ...(ingress.cwd ? { authoredWorkingFolder: true as const } : {}),
        authoredConnectedServiceIds: Object.entries(ingress.connectedServices?.bindingsByServiceId ?? {})
          .filter(([, binding]) => binding.source === 'connected')
          .map(([serviceId]) => serviceId),
        directLeadSessionCaller: startCaller?.directLeadSessionCaller,
        prepareWorkspaceTarget: resolution.prepareWorkspaceTarget,
        loadAttachedManagedDefaults: params.sessionId !== null
          ? (current, operation, snapshot, isLeadAccount) => loadAttachedRunManagedDefaults({
              current, operation, snapshot, projectKey: isLeadAccount ? this.sessionInteractionHost?.session.getProjectKey?.() : undefined,
              readLeadDefaults: isLeadAccount ? async () => await this.sessionInteractionHost?.session.readCurrentManagedDefaults?.() : undefined,
            }) : undefined,
        broughtPreset,
        detachedUsageLimitRecoveryContext,
        admitsAttachedUsageLimitRecovery: params.sessionId !== null && admitsOwnUsageLimitRecoveryPreference
          && (!inheritsSessionPreference || parentUsageLimitRecoveryPreference === undefined || params.launchProfileId !== undefined),
        ...(broughtContent ? { broughtStartContent: broughtContent } : {}),
        ...(startContentOmissions ? { startContentOmissions } : {}),
        ...(!workflow && broughtEnvironment && (broughtEnvironment.receipt || Object.keys(broughtEnvironment.values).length > 0)
          ? { startEnvironment: { ...(broughtEnvironment.receipt ? { receipt: broughtEnvironment.receipt } : {}),
              names: Object.keys(broughtEnvironment.values) } } : {}),
        resolveSideQuestionNativeFork: (current, parent, callbacks) => {
          if (parent?.status !== 'applied' || !current.sessionId) return;
          const metadata = this.sessionInteractionHost?.session.getMetadataSnapshot();
          if (!metadata?.path) return;
          const agentId = resolveExecutionRunRuntimeBackendId(current.runnerAgentTarget ?? current.backendTarget);
          const parentAgentId = resolveExecutionRunRuntimeBackendId(parent.backendTarget);
          const definition = resolution.engineRegistry?.contributions.agentDefinitionsById.get(agentId)?.richDefinition?.definition;
          const verdict = evaluateNativeForkEligibility({
            agentId: parentAgentId, metadata, forkPoint: { type: 'latest' },
            sessionCapabilities: readAgentSessionCapabilities(definition),
            run: {
              parent: { agentId: parentAgentId, connectedServices: parent.connectedServices },
              child: { agentId, connectedServices: current.connectedServices },
              workspaceMatches: (current.cwd ?? this.cwd) === metadata.path,
              usesProviderModel: usesExecutionRunProviderModel(parent) || usesExecutionRunProviderModel(current),
            },
          });
          if (verdict.strategy !== 'native') return;
          const providerSessionId = readProviderSessionIdSessionState(metadata).value;
          if (providerSessionId) return {
            source: { sessionId: current.sessionId, providerSessionId, cwd: metadata.path },
            runtimeDescriptorV1: readRuntimeDescriptorV1FromMetadata(metadata) ?? undefined,
            ...callbacks,
          };
          return undefined;
        },
        resolveSideQuestionReplaySeed: async (current, authorization) => {
          const replay = current.replay;
          if (replay?.kind !== 'side_question.v1') return;
          const sessionId = current.sessionId ?? replay.sessionId;
          if (!sessionId) return;
          const requester = readRequesterAccountActionTransportContext(authorization);
          if (!requester) throw createExecutionRunCodedError('requester_account_context_unavailable', 'Side question context requires the asking Account');
          const requesterSettings = this.readRequesterSettingsOperation(authorization, accountSnapshotResolver);
          const settings = replay.strategy === 'summary_plus_recent' ? requesterSettings?.readSnapshot()?.settings : undefined;
          const summaryRunner = settings?.sessionReplaySummaryRunnerV1;
          const cwd = current.cwd ?? this.cwd;
          const agentId = resolveExecutionRunRuntimeBackendId(current.runnerAgentTarget ?? current.backendTarget);
          // Only a Run inside the Session is handed the tool that reads it.
          const renderInvocation = current.sessionId && replay.transcriptAccess && current.permissionMode === 'read_only'
            ? buildSessionTranscriptRetrievalInvocation({
                agentId,
                agentCatalogEntry: resolution.engineRegistry?.contributions.agentDefinitionsById.get(agentId)?.catalogEntry ?? null,
                sessionId,
                directory: cwd,
              })
            : null;
          const { resolveReplaySeedDraft } = await import('@/session/replay/resolveReplaySeedDraft');
          const seeded = await runWithServerHttpBaseUrl(requester.serverHttpBaseUrl, () => resolveReplaySeedDraft({
            credentials: requester.credentials,
            resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${requester.credentials.token}` }),
            cwd,
            source: { kind: 'side_question', sessionId },
            strategy: replay.strategy,
            maxSeedChars: replay.maxSeedChars,
            recentMessagesCount: null,
            candidateLimit: configuration.replaySeedCandidateLimit,
            summaryRunner,
            ...(summaryRunner && settings && requesterSettings ? {
              summaryExecution: {
                credentials: requester.credentials,
                signal: current.signal,
                deps: {
                  readCandidates: () => readLlmTaskRunnerCandidatesOnThisMachine({
                    credentials: requester.credentials,
                    savedSecretOperationContext: requesterSettings,
                    signal: current.signal,
                  }, settings),
                  executeStart: this.bindReplaySummaryStart({
                    current, authorization, serverId: authorization?.binding.serverIdentityId,
                    serverUrl: requester.serverHttpBaseUrl, resolveAccountSettings: () => settings,
                  }),
                },
              },
            } : {}),
            ...(renderInvocation ? { retrieval: { sessionId, renderInvocation } } : {}),
          }));
          if (seeded.status === 'seeded') return seeded.seedDraft;
          if (seeded.status === 'no_source_dialog') return;
          const reason = seeded.status === 'unavailable' ? seeded.reason ?? seeded.status : seeded.status;
          throw Object.assign(createExecutionRunCodedError('execution_run_context_unavailable', reason), {
            details: { reason },
          });
        },
        ...(finalizeStartParamsForRuntime ? { finalizeStartParamsForRuntime } : {}),
        resolveAccountSettingsSnapshot: accountSnapshotResolver,
        childSelectionContext: {
          lifecycle: preparedParams.sessionId === null || preparedParams.workflowRunId
            || crewRowNamesOwnSelection(preparedParams) || usesBackgroundTaskRunner ? 'independent' : 'attached',
          readAppliedParentSelection: appliedSessionSelection
            ? () => appliedSessionSelection
            : this.readAppliedParentSelectionReader(
              preparedParams, preparedParams.intent === 'delegate' && (requestedBy === 'account_owner'
                || (this.runtimeAccountId !== undefined && preparedParams.personStarterAccountId === this.runtimeAccountId)),
            ),
          ...(summarySelection ? { resolvedSelection: summarySelection } : {}),
        },
        profileCatalog: resolution.profileCatalog,
        ...(resolution.engineRegistry
          ? { contributions: resolution.engineRegistry.contributions }
          : {}),
        parentProvider: this.parentProvider,
        sendAcp: this.sendAcp,
        streamedTranscriptSession: this.streamedTranscriptSession,
        createRuntime: runtimeSnapshot.createRuntime,
        ...(broughtEnvironment || secretReferenceOverlay || requiredMachineSecretNames?.length
          ? {
              admitSecretReferenceOverlay: async requester => {
                if (broughtEnvironment) {
                  assertRequiredMachineSecrets(requiredMachineSecretNames ?? [], broughtEnvironment.values);
                  return broughtEnvironment.values;
                }
                assertRequiredMachineSecrets(requiredMachineSecretNames ?? [], resolveExecutionRunLaunchAuthority({
                  run: { ...preparedParams, executionAuthorization: preparedParams.requesterExecutionAuthorization },
                  launch: preparedParams.projectLaunchContext, installedAccountId: this.runtimeAccountId,
                }) === 'installed_account' ? sessionProcessEnvironment() : undefined);
                if (!secretReferenceOverlay) return {};
                const useInvocationReader = admittedAccount || invocationAccountIsBound || !requester.foreign;
                return readLaunchSecretReferenceOverlayEnvironment({
                  resolveAccountSettingsSnapshot: useInvocationReader ? admittedAccount?.read ?? accountSnapshotResolver : undefined,
                  requesterOperation: useInvocationReader ? undefined : requester.operation,
                  secretReferenceOverlay,
                  signal: preparedParams.signal,
                  onAccountSnapshot: requester.onAccountSnapshot,
                });
              },
            }
          : {}),
        getNowMs: this.getNowMs,
        budgetRegistry: this.budgetRegistry,
        getPermissionRequestStore: this.resolvePermissionRequestStore.bind(this),
        runs: this.runs,
        controllers: this.controllers,
        enqueueMarkerWrite: this.enqueueMarkerWrite.bind(this),
        writeActivityMarker: this.writeActivityMarker.bind(this),
        finishRun: (id, next, result, structuredMeta) => {
          settleWorker(id);
          return this.finishRun(id, next, result, structuredMeta);
        },
        executeBoundedRun: (args) => this.executeBoundedRun(args, resolution.profileCatalog),
        send: (runId, { actionRequestAttributionV1, ...sendParams }) => {
          this.readRunTranscriptSecrets(runId, secrets);
          return this.takeTurn(runId, {
            ...sendParams,
            initialInputAlreadyPublished: true,
            requestedBy: actionRequestAttributionV1 ?? 'not_named',
            ...(runInteractionStore ? { permissionRequestStore: runInteractionStore } : {}),
          });
        },
        ...(this.sessionInteractionHost?.session.enqueueSessionUserMessageWithDisposition
          ? {
              enqueueRetainedRunInitialInput: async ({ runId, text, localId, requestedAction }) => {
                return await this.sessionInteractionHost!.session.enqueueSessionUserMessageWithDisposition!({
                  text,
                  localId,
                  inputAdmission: this.buildRunInputAdmission(runId),
                  recipient: { kind: 'execution_run', runId },
                  startsExecutionRun: true,
                  requestedAction,
                });
              },
            }
          : {}),
        voiceAgentManager: this.voiceAgentManager,
        onPublicStateUpdated: this.emitPublicStateUpdated.bind(this),
        attachRetainedRunSessionInput: (attachParams) => this.attachRetainedRunSessionInput(attachParams),
        registerRunOccurrence: (occurrenceParams) => {
          const { controller } = occurrenceParams;
          if (startsDetachedInput && controller.kind === 'backend' && !preparedParams.workflowRunId) {
            runInteractionStore ??= createStandaloneExecutionRunPermissionStore(occurrenceParams.runId);
            controller.standalonePermissionRequestStore = runInteractionStore;
          }
          // Detached input custody must be ready before provisioning can send
          // the first prompt. Attached Runs use the Session-owned dispatcher.
          if (startsDetachedInput && controller.kind === 'backend' && runInteractionStore && preparedParams.localInputId
            && (preparedParams.runClass === 'bounded' || controller.initialInputPending)) {
            this.bindDetachedPermissionInput(controller, preparedParams.localInputId, runInteractionStore);
          }
          this.readRunTranscriptSecrets(occurrenceParams.runId, secrets);
          return this.registerRunOccurrence(occurrenceParams, settleWorker);
        },
      });
      const startedRun = connectedServicesDefaultWarning ? this.runs.get(started.runId) : undefined;
      if (startedRun) this.runs.set(startedRun.runId, { ...startedRun, connectedServicesDefaultWarning });
      this.readRunTranscriptSecrets(started.runId, secrets);
      const startedController = this.controllers.get(started.runId);
      if (startedController) {
        startedController.readNativeOfferedModel = resolution.readNativeOfferedModel;
        startedController.nativeModelRegistry = resolution.nativeModelRegistry;
      }
      if (preparedParams.intent !== 'voice_agent') this.emitPublicStateUpdated(started.runId);
      await this.emitLifecycleHookEvent({
        eventId: 'executionRun.started',
        runId: started.runId,
        payload: {
          sessionId: preparedParams.sessionId,
          runId: started.runId,
          intent: preparedParams.intent,
          runtimeTargetKeys: [buildBackendTargetKey(preparedParams.backendTarget)],
          runClass: preparedParams.runClass,
          ioMode: preparedParams.ioMode,
          retentionPolicy: preparedParams.retentionPolicy,
          permissionMode: preparedParams.permissionMode,
        },
      });
      return started;
    } catch (error) {
      if (nativeStart && !this.runs.has(nativeStart.identity.runId)) {
        try {
          await params.projectLaunchContext?.disposeNativeOperation?.();
        } catch {
          logger.warnLocalFile('[EXECUTION RUN] Project launch cleanup failed after Start refusal', { runId: nativeStart.identity.runId });
        }
        throw markExecutionRunStartFailure(error, 'noRunCreated');
      }
      throw error;
    } finally {
      await runtimeSnapshot.releaseOwner();
    }
  }

  private resolveBoundedTimeoutMs(params: ExecutionRunManagerStartParams): number | null {
    if (typeof params.boundedTimeoutMs === 'number' && Number.isFinite(params.boundedTimeoutMs) && params.boundedTimeoutMs >= 1) {
      return Math.floor(params.boundedTimeoutMs);
    }
    return this.boundedTimeoutMs;
  }

  private async authorizeRunProviderEffect(runId: string, options?: Readonly<{
    retainedSessionInput?: boolean;
    reopenForInput?: (run: ExecutionRunState) => Promise<ExecutionRunEnsureResult>;
    signal?: AbortSignal;
  }>): Promise<ExecutionRunSendAdmission> {
    const run = this.runs.get(runId);
    const controller = this.controllers.get(runId) ?? null;
    const canAcceptInput = (candidate: ExecutionRunState | undefined): boolean => Boolean(candidate
      && resolveExecutionRunLifecycle(candidate, controller, 'input').projection.state === 'current');
    const unavailable = () => ({ ok: false as const, errorCode: 'execution_run_not_allowed', error: 'Run is unavailable for new input' });
    if (!run || !canAcceptInput(run)) {
      return unavailable();
    }
    if (options?.retainedSessionInput && controller?.kind === 'backend' && !controller.turnInFlight) {
      const cause = controller.lastInputTurn?.error?.runtimeIssueV1?.failureCause;
      if (shouldReopenAfterPersonalProviderCredentialRefusal(cause, run.launch?.modelSelection)
        && resolveExecutionRunLifecycle(run, null, 'input').projection.state === 'recoverable') {
        // Acquire the current App-managed Provider key on the next admitted message.
        // The failed turn has already settled and is never replayed here.
        const refusal = createProviderErrorV1('provider_endpoint_unauthorized');
        return { ok: false, errorCode: refusal.code, error: describeProviderRefusalV1(refusal) };
      }
    }
    const registration = run.launch?.connectedServicesRegistration;
    if (!registration) return { ok: true };
    const changed = {
      ok: false as const,
      errorCode: EXECUTION_RUN_ACCOUNTS_CHANGED,
      error: 'Connected-service credentials changed. Restart or resume this execution run before sending.',
    };
    const checker = this.checkConnectedServicesGenerationCurrent;
    if (!checker) return changed;
    let generation: Awaited<ReturnType<typeof checker>> | undefined;
    try {
      generation = await checker({ runId, registration,
        ...(controller?.kind === 'backend' ? { signal: controller.backend.getRuntimeLifetimeSignal() } : {}),
      });
    } catch {
      // Only a known change refuses: a message is not lost because nobody could be asked.
    }
    const readCurrentRun = () => {
      const current = this.runs.get(runId);
      return current && canAcceptInput(current) && this.controllers.get(runId) === controller ? current : undefined;
    };
    const current = readCurrentRun();
    if (!current) return unavailable();
    // Publishing the preceding answer replaces the Run row, but preserves the applied registration.
    if (current.launch?.connectedServicesRegistration !== registration) return changed;
    if (generation?.current !== false) return { ok: true };

    if (current.sessionId === null && generation.refusal === POOL_WITHOUT_ACCOUNT) {
      return { ok: false, errorCode: generation.refusal, error: describePoolWithoutAccountV1() };
    }

    const reopenForInput = options?.reopenForInput;
    if (!generation.personalPoolChanged || !reopenForInput || controller?.kind !== 'backend'
      || current.sessionId !== null || controller.turnCount === 0 || controller.initialInputPending
      || resolveExecutionRunLifecycle(current, null, 'input').projection.state !== 'recoverable') return changed;

    return { ...changed, reopen: async () => {
      // The sender has waited for the preceding turn. Retire only that exact occurrence after its host writes.
      const turnEpoch = controller.turnEpoch;
      const barrier = controller.pendingHostBarrier;
      const signal = options?.signal;
      try {
        if (barrier) await awaitExecutionRunObservation(Promise.race([barrier, controller.terminalPromise]), signal);
      } catch {
        if (!signal?.aborted) return unavailable();
      }
      if (signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'Execution run send cancelled' };
      const retained = readCurrentRun();
      if (!retained || retained.launch?.connectedServicesRegistration !== registration) return unavailable();
      if (controller.turnEpoch !== turnEpoch || controller.turnInFlight || controller.detachedReport
        || controller.directTurnAdmission || controller.delegatedTurn || controller.pendingHostBarrier !== barrier) {
        return { ok: false, errorCode: 'execution_run_busy', error: 'Run is busy' };
      }
      const admitted = { ...retained, inputTurns: this.projectInputTurns(retained, controller) };
      this.runs.set(runId, admitted);
      cancelExecutionRunController(controller);
      await settleExecutionRunController({ runId, controller, controllers: this.controllers });
      if (signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'Execution run send cancelled' };
      if (this.runs.get(runId) !== admitted || this.controllers.has(runId)) return unavailable();
      const reopened = await reopenForInput(admitted);
      if (!reopened.ok) return reopened;
      const replacement = this.controllers.get(runId);
      if (replacement?.kind !== 'backend' || replacement === controller) return unavailable();
      return { ok: true, controller: replacement };
    } };
  }

  /**
   * Asked once for each message that gets its own turn, with the Run's own model: the Session can run on another one.
   * The turn before it isn't touched.
   */
  private async readRunAccessWithdrawal(runId: string): Promise<ReturnType<typeof createDirectCredentialWithdrawalError> | null> {
    const run = this.runs.get(runId);
    const model = run?.launch?.teamCredentialModel;
    const controller = this.controllers.get(runId);
    if (model?.deliveryMode !== 'direct' || controller?.kind !== 'backend') return null;
    const requester = run?.sessionId === null
      ? readRequesterAccountActionTransportContext(run.executionAuthorization) ?? controller.requesterSessionBootstrap : undefined;
    // This computer's Account never answers for somebody else's Run.
    if (run?.sessionId === null && !requester
      && resolveExecutionRunRequesterAccountId(run, this.runtimeAccountId) !== this.runtimeAccountId) return null;
    // Only a known withdrawal refuses, as for the Run's accounts.
    const scope = await this.readModelWithdrawal?.({ model: { resourceId: model.resourceId, teamId: model.teamId },
      ...(requester ? { requester } : {}), signal: controller.backend.getRuntimeLifetimeSignal() }).catch(() => null);
    return scope ? createDirectCredentialWithdrawalError(scope) : null;
  }

  private async executeBoundedRun(args: {
    runId: string;
    callId: string;
    sidechainId: string;
    startedAtMs: number;
    interruptedInputIds?: readonly string[];
    params: ExecutionRunManagerStartParams;
    initialSenderLimits?: ExecutionRunNativeInputContext['senderLimits'];
    initialInputAdmission?: Readonly<{
      resolve: () => void;
      reject: (error: Error) => void;
      checkpointInputWork: () => Promise<void>;
      requestLocalId?: string;
    }>;
  }, profileCatalog = this.executionRunProfileCatalog): Promise<void> {
    const { runId, sidechainId } = args;
    const controller = this.controllers.get(runId);
    const session = this.sessionInteractionHost?.session;
    const publishInputReply: Parameters<typeof executeBoundedBackendRun>[0]['publishInputReply'] =
      controller?.kind === 'backend' && session && this.runs.get(runId)?.sessionId === session.sessionId
      ? async ({ turnId, finishedAtMs, result }) => {
          const inputTurn = controller.lastInputTurn;
          if (inputTurn?.turnId !== turnId) return;
          if (result.kind === 'failed' || result.kind === 'cancelled' || result.kind === 'terminal_no_result') {
            await awaitHomeUntilExecutionRunEnds(controller, fulfillExecutionRunInputReply({ session, turnId, inputIds: inputTurn.inputIds,
              outcome: result, isCurrent: () => !this.isRunControllerReplaced(runId, controller) }));
            return;
          }
          if (result.kind === 'streamed') {
            controller.lastInputTurn = { ...inputTurn, committedResultLocalId: result.localId,
              ...(result.awaitsHome ? { resultAwaitsHome: true } : {}) };
          } else {
            await this.commitRunCompletionMessage({ runId, controller, provider: this.parentProvider,
              body: { type: 'message', message: result.text, sidechainId }, meta: { ...result.meta, runtimeTurnId: turnId },
              localId: `${turnId}:answer`, finishedAtMs });
          }
          await this.commitRunCompletionMarker(runId, controller, turnId, finishedAtMs);
        }
      : undefined;
    // No caller waits for this. The Run already holds its ending; an error nobody takes would end the whole Session.
    await executeBoundedBackendRun({
      ...(publishInputReply ? { publishInputReply } : {}),
      ...(controller?.kind === 'backend'
        ? {
          attachFollowUpInput: () => this.attachBoundedRunSessionInput(runId, controller, true),
          publishPersonStop: async (turnId, emittedAtMs) => {
            const transcript = this.createSessionOwnedRunScope(runId, controller)?.projectRunTranscriptSession();
            if (!transcript) return;
            await commitRuntimeTurnCancellationMarker({ session: transcript, provider: this.parentProvider,
              event: { kind: 'turn-cancelled', turnId, cause: 'user', emittedAtMs } });
          },
        } : {}),
      ...args,
      profileCatalog,
      controllers: this.controllers,
      runs: this.runs,
      installedAccountId: this.runtimeAccountId,
      sendAcp: this.readRunTranscriptPublisher(runId),
      parentProvider: this.parentProvider,
      getNowMs: this.getNowMs,
      boundedTimeoutMs: this.resolveBoundedTimeoutMs(args.params),
      waitForStateChange: signal => this.waitForRunStateChange(runId, signal),
      finishRun: this.finishRun.bind(this),
      onPublicStateUpdated: this.emitPublicStateUpdated.bind(this),
    }).catch((error: unknown) => {
      logger.warn('[EXECUTION RUN] An ended background Run could not store everything', { runId, code: projectExecutionRunError(error, { runId }).code });
    });
  }

  async send(
    runId: string,
    params: ExecutionRunTurnInput & Readonly<{ requestedBy?: ExecutionRunRequestedBy }>,
  ): ReturnType<typeof sendBackendLongLivedRun> {
    return await this.takeTurn(runId, { ...params, requestedBy: params.requestedBy ?? 'not_named' });
  }

  private async takeTurn(
    runId: string,
    params: RequestedTurnInput,
  ): ReturnType<typeof sendBackendLongLivedRun> {
    // Every turn of a Run masks with the secrets its own launches registered (detached: in the daemon).
    return await runInExecutionRunTranscriptSecretScope(this.readRunTranscriptSecrets(runId), () => this.sendInRunSecretScope(runId, params));
  }

  private async sendInRunSecretScope(
    runId: string,
    input: RequestedTurnInput,
  ): ReturnType<typeof sendBackendLongLivedRun> {
    if (!input.admittedRun) await this.recoverRetainedRun(runId);
    const { requestedBy, continuationAfterRestart, interruptedInputIds, initialInputAlreadyPublished, ...turn } = input;
    const requester = resolveExecutionRunRequester(requestedBy,
      this.runs.get(runId)?.launch?.actionRequestAttributionV1, this.runtimeAccountId);
    let params: ExecutionRunTurnInput & Pick<ExecutionRunManagerStartParams, 'actionRequestAttributionV1'> = {
      ...turn, ...(requester ? { actionRequestAttributionV1: requester } : {}) };
    this.ensurePermissionResponseTargetHandlerRegistered();
    const run = this.runs.get(runId) ?? null;
    if (!run || (params.admittedRun && run !== params.admittedRun)) {
      return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
    }
    if (isSideQuestionForAnotherAccount(run, this.runtimeAccountId)) return { ok: false, ...SIDE_QUESTION_RUNNER_UNAVAILABLE };
    if (!continuationAfterRestart && (this.restoredRunWaits.has(runId) || (run.interruptedInput && !this.controllers.has(runId)))) {
      return { ok: false, errorCode: 'execution_run_busy', error: 'Run is busy' };
    }
    const accountSnapshotResolver = this.bindInvocationAccountSettingsSnapshot(params.projectLaunchContext?.ingress);
    if (run.sessionId === null) {
      const authority = resolveExecutionRunInputAuthority({ permissionMode: run.permissionMode,
        ...(Object.hasOwn(params, 'causalPermissionAuthority') ? { causalPermissionAuthority: params.causalPermissionAuthority } : {}),
        ...(params.effectiveCallerPermissionMode !== undefined ? { effectiveCallerPermissionMode: params.effectiveCallerPermissionMode } : {}),
      });
      if (!authority.ok) return authority;
      params = { ...params, causalPermissionAuthority: authority.causalPermissionAuthority,
        effectiveCallerPermissionMode: authority.effectiveCallerPermissionMode };
    } else if (!params.pendingInput && !params.causalPermissionAuthority && params.effectiveCallerPermissionMode === undefined) {
      // A direct send that names no limits works under the Run's own permission, like its start.
      // With none, the Agent could ask nobody and its first question would stop the turn.
      params = { ...params, causalPermissionAuthority: readExecutionRunWorkAuthority(run, undefined) };
    }
    const startEnvironment = readResumedRunEnvironment(run, params);
    const incumbent = this.controllers.get(runId);
    if (incumbent?.kind === 'backend' && incumbent.delegatedTurn) {
      return { ok: false, errorCode: 'execution_run_busy', error: 'Run is busy' };
    }
    if ((params.permissionRequestStore || params.workflowObservationSink) && !params.localInputId?.trim()) {
      return {
        ok: false,
        errorCode: 'execution_run_invalid_action_input',
        error: 'A detached invocation binding requires an exact local input id',
      };
    }
    const turnInteraction = run.sessionId === null
      ? {
          permissionRequestStore: params.permissionRequestStore,
          handlePermissionResponseTarget: (dispatch: AgentStateResponseTargetDispatch, liveQuestionAnswer?: LiveQuestionAnswer) => (
            this.handleExecutionRunPermissionResponseTargetDispatch(dispatch, liveQuestionAnswer)
          ),
        }
      : {};

    let result: Awaited<ReturnType<typeof sendBackendLongLivedRun>>;

    const localInputId = params.localInputId;
    // A native recovery replays an input already recorded by the original turn.
    let transcriptInputId = localInputId?.trim() || params.actionRequestId;
    const recordInput = run.sessionId === null && !continuationAfterRestart && !initialInputAlreadyPublished
      ? (fallbackId?: string) => {
        transcriptInputId ||= fallbackId ?? randomUUID();
        return this.readDetachedTranscriptPublisher(this.runs.get(runId) ?? run)?.publishInput({
          localId: transcriptInputId,
          text: params.message,
          actor: params.inputActor,
        }) ?? Promise.resolve();
      } : undefined;
    const readRetainedInputRefusal = (inputId: string | undefined, includePendingInterventions = true) => {
      const exactId = inputId?.trim();
      const current = this.runs.get(runId);
      if (!exactId || !current) return undefined;
      const controller = this.controllers.get(runId);
      const inputTurns = this.projectInputTurns(current, controller);
      const pending = includePendingInterventions && controller?.kind === 'backend'
        && (controller.activeLiveIntervention?.localInputId === exactId
          || controller.admittedLiveInterventions.some(input => input.localInputId === exactId));
      if (pending || [inputTurns?.current, inputTurns?.last].some(turn => turn?.inputIds.includes(exactId))) {
        return { ok: false as const, errorCode: 'execution_run_invalid_action_input',
          error: 'This Run already has this input; new work requires a fresh localInputId' };
      }
      return undefined;
    };
    if (params.resume === true || params.delivery === 'prompt') {
      const retained = readRetainedInputRefusal(localInputId);
      if (retained) return retained;
    }
    if (params.resume === true && run.runClass === 'bounded') {
      const lifecycle = resolveExecutionRunLifecycle(run, this.controllers.get(runId) ?? null);
      if (lifecycle.projection.state === 'recoverable_with_input' || continuationAfterRestart) {
        let prompt = params.message;
        let structuredInput = params.structuredInput;
        const host = this.sessionInteractionHost;
        const pending = params.pendingInput?.input;
        if (run.sessionId !== null && (pending || structuredInput)) {
          if (!pending && structuredInput?.imageInputs?.some(image => image.kind === 'localImage' && image.provenance?.kind === SESSION_ATTACHMENT_UPLOAD_STRUCTURED_INPUT_PROVENANCE_KIND)) {
            return EXECUTION_RUN_RECOVERY_ATTACHMENT_REFUSAL_V1;
          }
          if (!host || !localInputId) return EXECUTION_RUN_RECOVERY_ATTACHMENT_REFUSAL_V1;
          const signal = params.signal ? AbortSignal.any([params.signal, this.homeRefused.signal]) : this.homeRefused.signal;
          const requesterAccountId = pending?.authorAccountId
            ?? (requester ? requester.requester?.accountId : resolveExecutionRunRequesterAccountId(run));
          const referenceAuthorization = readRunRequesterAuthorization(params.projectLaunchContext?.ingress) ?? run.executionAuthorization;
          const { composerAttachments, ...context } = this.bindRunStructuredInputContext(
            host, signal, requesterAccountId, referenceAuthorization,
          );
          try {
            let attachments = readSessionAttachmentDescriptorsV1(pending?.meta);
            const authoredMeta = structuredInput ? { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: structuredInput } : {};
            if (!pending && hasRawSessionAttachmentSelectionV1(authoredMeta)) {
              const resolveSessionAttachment = host.resolveSessionAttachment;
              if (!resolveSessionAttachment) return EXECUTION_RUN_RECOVERY_ATTACHMENT_REFUSAL_V1;
              const projected = projectRawIngressSessionAttachmentsV1({
                sessionId: run.sessionId, text: params.message, meta: authoredMeta, resolveSessionAttachment,
              });
              const admitted = admitSessionStructuredInputV1({
                ...projected, admissionPolicy: { allowedLocalImagePaths: projected.allowedLocalImagePaths },
              });
              structuredInput = admitted.structuredInput ?? undefined;
              attachments = readSessionAttachmentDescriptorsV1(admitted.meta);
            }
            const media = pending && structuredInput
              ? readAdmittedSessionMediaInputForDispatchV1({ meta: pending.meta, structuredInput })
              : undefined;
            if (media?.status === 'invalid') {
              return { ok: false, errorCode: 'session_structured_input_invalid', error: 'Invalid structured input' };
            }
            const resolved = await resolveStructuredInputProviderDispatchContext({
              ...context,
              structuredInput,
              attachments,
              ...(media?.status === 'admitted' ? { sessionMedia: media.media } : {}),
              uploadWorkspace: host.session.getMetadataSnapshot()?.path ?? this.cwd,
              signal,
              ...(composerAttachments ? { composerAttachments: { ...composerAttachments, localId: localInputId } } : {}),
            });
            prompt = renderSessionInputContextPromptV1({ ...resolved.promptContext, transformedUserText: params.message });
            structuredInput = resolved.structuredInput ?? undefined;
          } catch (error) {
            if (!signal.aborted) {
              if (error instanceof SessionStructuredInputAdmissionError && error.code === 'session_structured_input_session_attachment_invalid') {
                return EXECUTION_RUN_RECOVERY_ATTACHMENT_REFUSAL_V1;
              }
              if (pending && isStructuredInputPreparationPending(error)) throw error;
              const preparation = readStructuredInputPreparationFailure(error);
              if (pending && preparation) return { ok: false, errorCode: preparation.code, error: preparation.message };
              const refusal = projectExecutionRunError(error, { runId, requestId: params.actionRequestId ?? requester?.requestRef });
              return { ok: false, errorCode: refusal.code, error: refusal.message,
                ...(refusal.failureCause ? { failureCause: refusal.failureCause } : {}) };
            }
          }
          if (signal.aborted) {
            return { ok: false, errorCode: pending ? 'session_input_cancelled' : 'cancelled', error: 'Execution run send cancelled' };
          }
        }
        const personInput = isVerifiedRunPersonInput(pending?.inputAdmissionReceipt);
        const heldReports = personInput && localInputId
          ? await this.readRunWorkerReportHold(run, { acceptingLocalId: localInputId, signal: params.signal }) : false;
        const ensured = await this.ensure(runId, {
          resume: true,
          inputFollowsResume: true,
          boundedTurnFollows: true,
          continuationAfterRestart,
          signal: params.signal,
          admittedRun: run,
          ...(startEnvironment ? { startEnvironment } : {}),
          resolveAccountSettingsSnapshot: accountSnapshotResolver,
          ...(params.projectLaunchContext ? { projectLaunchContext: params.projectLaunchContext } : {}),
          ...(params.causalPermissionAuthority
            ? { causalPermissionAuthority: params.causalPermissionAuthority }
            : {}),
          ...(params.actionRequestAttributionV1 ? { actionRequestAttributionV1: params.actionRequestAttributionV1 } : {}),
        });
        if (!ensured.ok) return ensured;

        const resumedRun = this.runs.get(runId);
        if (!resumedRun || resumedRun.status !== 'running') {
          return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
        }
        const controller = this.controllers.get(runId);
        const resumedInputId = localInputId ?? (resumedRun.sessionId === null ? randomUUID() : undefined);
        if (resumedRun.sessionId === null && controller?.kind === 'backend' && resumedInputId) {
          this.bindDetachedPermissionInput(controller, resumedInputId,
            params.permissionRequestStore ?? createStandaloneExecutionRunPermissionStore(runId));
        }
        if (params.pendingInput) {
          if (controller?.kind !== 'backend') {
            return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Run is unavailable' };
          }
          const pendingInput = params.pendingInput;
          const reports = personInput && localInputId
            ? await this.preparePersonInputReports(run, controller, localInputId, heldReports) : undefined;
          if (reports?.text) prompt = [prompt, reports.text].join('\n\n');
          controller.pendingInputAcceptance = pendingInput.acceptance.then(outcome => {
            if (outcome === 'accepted' && personInput) {
              // This recovery is the person's next turn. A later Stop still wins.
              if (reports) reports.acknowledgeAccepted();
              else controller.personStopTurnId ??= null;
            }
            return outcome;
          });
          const signal = controller.backend.getRuntimeLifetimeSignal();
          let unsubscribe: (() => void) | undefined;
          const release = () => { unsubscribe?.(); signal.removeEventListener('abort', release); };
          unsubscribe = controller.backend.subscribeProviderInputOutcomes?.(outcome => {
            if (outcome.localId !== params.localInputId) return;
            pendingInput.observe(outcome);
            if (isSessionProviderInputOutcomeTerminal(outcome)) release();
          });
          signal.addEventListener('abort', release, { once: true });
          if (signal.aborted) release();
        }
        const resumeOptions = resolveExecutionRunResumeBackendOptions({ run: resumedRun });
        let resolveAdmission!: () => void;
        let rejectAdmission!: (error: Error) => void;
        const admission = new Promise<void>((resolve, reject) => {
          resolveAdmission = resolve;
          rejectAdmission = reject;
        });
        void this.executeBoundedRun({
          runId,
          callId: resumedRun.callId,
          sidechainId: resumedRun.sidechainId,
          startedAtMs: resumedRun.startedAtMs,
          interruptedInputIds,
          params: {
            sessionId: resumedRun.sessionId,
            intent: resumedRun.intent,
            backendTarget: resumedRun.backendTarget,
            accountSettings: resumedRun.runtimeSettings?.accountSettings ?? null,
            instructions: prompt,
            ...(resumeOptions.start?.intentInput !== undefined
              ? { intentInput: resumeOptions.start.intentInput }
              : {}),
            ...(resumedInputId ? { localInputId: resumedInputId } : {}),
            ...(params.resultContract ? { resultContract: params.resultContract } : {}),
            ...(structuredInput ? { structuredInput } : {}),
            ...(params.workflowObservationSink
              ? { workflowObservationSink: params.workflowObservationSink }
              : {}),
            ...(resumeOptions.start?.cwd ? { cwd: resumeOptions.start.cwd } : {}),
            ...(resumeOptions.start?.capabilitySelection ? { capabilitySelection: resumeOptions.start.capabilitySelection } : {}),
            ...(resumedRun.display ? { display: resumedRun.display } : {}),
            ...(resumedRun.launch?.launchOrigin ? { launchOrigin: resumedRun.launch.launchOrigin } : {}),
            ...(resumeOptions.modelId ? { modelId: resumeOptions.modelId } : {}),
            ...(resumeOptions.modelSelection ? { modelSelection: resumeOptions.modelSelection } : {}),
            ...(resumeOptions.runnerAgentTarget ? { runnerAgentTarget: resumeOptions.runnerAgentTarget } : {}),
            ...(resumeOptions.teamCredentialModel ? { teamCredentialModel: resumeOptions.teamCredentialModel } : {}),
            ...(resumeOptions.sessionConfigOptionOverrides
              ? { sessionConfigOptionOverrides: resumeOptions.sessionConfigOptionOverrides }
              : {}),
            ...(resumeOptions.connectedServices !== undefined
              ? { connectedServices: resumeOptions.connectedServices }
              : {}),
            ...(params.causalPermissionAuthority
              ? { causalPermissionAuthority: params.causalPermissionAuthority }
              : {}),
            ...(params.actionRequestAttributionV1 ? { actionRequestAttributionV1: params.actionRequestAttributionV1 } : {}),
            permissionMode: resumedRun.permissionMode,
            workspaceWrites: resumeOptions.workspaceWrites,
            retentionPolicy: resumedRun.retentionPolicy,
            runClass: resumedRun.runClass,
            ioMode: resumedRun.ioMode,
            ...(resumedRun.notifyParentOnCompletion === true ? { notifyParentOnCompletion: true } : {}),
            runReportPolicy: resumedRun.runReportPolicy ?? { preset: 'important' },
            ...(resumeOptions.start?.profileId ? { profileId: resumeOptions.start.profileId } : {}),
            ...(resumedRun.profileSourceCustody ? { profileSourceCustody: resumedRun.profileSourceCustody } : {}),
            resumeHandle: resumedRun.resumeHandle,
          },
          initialSenderLimits: params.senderLimits,
          initialInputAdmission: {
            requestLocalId: params.requestLocalId,
            resolve: resolveAdmission,
            reject: rejectAdmission,
            checkpointInputWork: async () => {
              await this.writeActivityMarker(runId, this.getNowMs(), { force: true, checkpointOnly: true });
              if (recordInput && resumedInputId) await recordInput(resumedInputId);
            },
          },
        }, this.readRunProfileCatalog(runId));
        try {
          await admission;
        } catch (error) {
          const failure = projectExecutionRunError(error, {
            runId, requestId: params.actionRequestId ?? params.actionRequestAttributionV1?.requestRef,
          });
          return { ok: false, errorCode: failure.code, error: failure.message,
            ...(failure.failureCause ? { failureCause: failure.failureCause } : {}), ...readTeamCredentialRefusalAnswer(failure) };
        }
        await this.emitLifecycleHookEvent({
          eventId: 'executionRun.messageSent',
          runId,
          payload: {
            sessionId: run.sessionId,
            runId,
            message: params.message,
            resume: true,
          },
        });
        return { ok: true };
      }
    }

    if (params.pendingInput) {
      return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Run is unavailable' };
    }
    if (run.runClass === 'bounded') {
      const ctrl = this.controllers.get(runId) ?? null;
      if (!ctrl || ctrl.kind !== 'backend' || !ctrl.runtimeId) {
        return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
      }
      if (ctrl.cancelled) return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
      if (!ctrl.turnInFlight) return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not in flight' };
      const delivery = normalizeExecutionRunSendDelivery(params.delivery);
      const exactPrompt = delivery === 'prompt' && run.retentionPolicy === 'resumable' && ctrl.boundedInput !== undefined;
      if (!exactPrompt) {
        const exactRefusal = readExactInFlightRunInputRefusal(params);
        if (exactRefusal) return exactRefusal;
      }
      if (
        ctrl.turnCancelReason === 'outcome_unknown'
        && ctrl.turnCancelEpoch === ctrl.turnEpoch
      ) {
        return { ok: false, errorCode: 'execution_run_busy', error: 'Run is busy' };
      }

      if (params.signal?.aborted) {
        return { ok: false, errorCode: 'cancelled', error: 'Execution run send cancelled' };
      }
      // enqueue: bounded runner will implement delivery semantics while the turn is running
      result = await new Promise((resolve) => {
        let settled = false;
        let onAbort: (() => void) | null = null;
        const finish = (result: Awaited<ReturnType<typeof sendBackendLongLivedRun>>) => {
          if (settled) return;
          settled = true;
          if (onAbort) params.signal?.removeEventListener('abort', onAbort);
          resolve(result);
        };
        const queuedMessage = {
          message: params.message,
          ...(params.structuredInput ? { structuredInput: params.structuredInput } : {}),
          delivery,
          ...(exactPrompt ? {
            localInputId: localInputId?.trim() || (params.resultContract ? randomUUID() : undefined),
            resultContract: params.resultContract,
          } : {}),
          ...(params.causalPermissionAuthority
            ? { causalPermissionAuthority: params.causalPermissionAuthority }
            : {}),
          ...(params.actionRequestAttributionV1 ? { actionRequestAttributionV1: params.actionRequestAttributionV1 } : {}),
          ...(params.effectiveCallerPermissionMode !== undefined
            ? { effectiveCallerPermissionMode: params.effectiveCallerPermissionMode } : {}),
          ...(recordInput ? { publishInput: recordInput } : {}),
          authorizeProviderEffect: async () => {
            if (exactPrompt) {
              // This intervention is already admitted and now occupies the active slot.
              const retained = readRetainedInputRefusal(localInputId, false);
              if (retained) throw createExecutionRunCodedError(retained.errorCode, retained.error);
            }
            const admission = await this.authorizeRunProviderEffect(runId);
            if (!admission.ok) {
              throw createExecutionRunCodedError(
                admission.errorCode ?? 'execution_run_connected_service_generation_refresh_required',
                admission.error ?? 'Connected-service credentials changed. Restart or resume this execution run before sending.',
              );
            }
          },
          resolve: () => finish({ ok: true }),
          reject: (error: Error) => {
            const failure = projectExecutionRunError(error, {
              runId, requestId: params.actionRequestId ?? params.actionRequestAttributionV1?.requestRef,
            });
            finish({ ok: false, errorCode: failure.code, error: failure.message,
              ...(failure.failureCause ? { failureCause: failure.failureCause } : {}) });
          },
        } as const;
        onAbort = () => {
          const index = ctrl.admittedLiveInterventions.indexOf(queuedMessage);
          if (index < 0) return;
          ctrl.admittedLiveInterventions.splice(index, 1);
          finish({
            ok: false,
            errorCode: 'cancelled',
            error: 'Execution run send cancelled',
          });
        };
        ctrl.admittedLiveInterventions.push(queuedMessage);
        if (ctrl.admittedLiveInterventionsSignal) {
          ctrl.admittedLiveInterventionsSignal.resolve();
          ctrl.admittedLiveInterventionsSignal = null;
        }
        params.signal?.addEventListener('abort', onAbort, { once: true });
        if (params.signal?.aborted) onAbort();
      });
      if (result.ok) {
        await this.emitLifecycleHookEvent({
          eventId: 'executionRun.messageSent',
          runId,
          payload: {
            sessionId: run.sessionId,
            runId,
            message: params.message,
            resume: false,
          },
        });
      }
      return result;
    }

    const ensureForInput = (admittedRun: ExecutionRunState, resume: true | 'if_running') => this.ensureInRunSecretScope(runId, {
      resume,
      inputFollowsResume: true,
      continuationAfterRestart,
      admittedRun,
      signal: params.signal,
      resolveAccountSettingsSnapshot: accountSnapshotResolver,
      ...(startEnvironment ? { startEnvironment } : {}),
      ...(params.projectLaunchContext ? { projectLaunchContext: params.projectLaunchContext } : {}),
      ...(params.causalPermissionAuthority ? { causalPermissionAuthority: params.causalPermissionAuthority } : {}),
      ...(params.actionRequestAttributionV1 ? { actionRequestAttributionV1: params.actionRequestAttributionV1 } : {}),
    });
    result = await sendBackendLongLivedRun({
      runId,
      reviewComments: this.reviewComments,
      params,
      ...(recordInput ? { publishInput: recordInput } : {}),
      interruptedInputIds,
      runs: this.runs,
      controllers: this.controllers,
      ...(params.resume === true || (!incumbent && run.status === 'running') ? {
        ensureForInput: () => ensureForInput(run, params.resume === true ? true : 'if_running'),
      } : {}),
      maxTurns: this.maxTurns,
      getNowMs: this.getNowMs,
      settleInputRefusal: (controller, error, retryable) => this.settleRetainedRunInputRefusal(
        runId, controller, error, { priorStatus: run.status, retryable },
      ),
      finishRun: this.finishRun.bind(this),
      sendAcp: (provider, body, options) => this.readRunTranscriptPublisher(runId)(provider, body, options),
      parentProvider: this.parentProvider,
      writeActivityMarker: this.writeActivityMarker.bind(this),
      ...(run.sessionId === null && run.retentionPolicy === 'resumable' ? {
        retainAnswer: (answerBarrier) => this.writeActivityMarker(runId, this.getNowMs(), { force: true }, answerBarrier)
          .catch(() => {
            logger.warn('[EXECUTION RUN] Run checkpoint unavailable', { runId, code: 'execution_run_state_unavailable' });
          }),
      } : {}),
      onPublicStateUpdated: this.emitPublicStateUpdated.bind(this),
      profileCatalog: this.executionRunProfileCatalog,
      authorizeProviderEffect: () => this.authorizeRunProviderEffect(runId, {
        reopenForInput: retained => ensureForInput(retained, 'if_running'),
        signal: params.signal,
      }),
      readRetainedInputRefusal,
      ...(run.launch?.teamCredentialModel?.deliveryMode === 'direct'
        ? { readAccessWithdrawal: () => this.readRunAccessWithdrawal(runId) } : {}),
      ...turnInteraction,
    });
    if (result.ok) {
      await this.emitLifecycleHookEvent({
        eventId: 'executionRun.messageSent',
        runId,
        payload: {
          sessionId: run.sessionId,
          runId,
          message: params.message,
          resume: params.resume === true,
        },
      });
    }
    return result;
  }

  async ensure(
    runId: string,
    params: Readonly<{
      actionInvocation?: ExecutionRunState['actionInvocation'];
      executionAuthorization?: ExecutionRunState['executionAuthorization'];
      resume?: boolean | 'if_running';
      signal?: AbortSignal;
      /** Host-only coupling used by bounded `send({ resume: true })`. */
      inputFollowsResume?: boolean;
      continuationAfterRestart?: InterruptedInputContinuation;
      /** The resumed one-shot Run's own loop connects the Session's queue. */
      boundedTurnFollows?: true;
      startEnvironment?: RunStartEnvironmentV1;
      /** The waiting message whose refusal opens this Run again. */
      reopenedForInput?: string;
      /** Pending-driven Ensure already owns returning waiting input if the Run ends. */
      pendingReturn?: 'caller';
      admittedRun?: ExecutionRunState;
      resolveAccountSettingsSnapshot?: ExecutionRunRuntimeCreateOptions['resolveAccountSettingsSnapshot'];
      causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
      actionRequestAttributionV1?: import('@happier-dev/protocol/actions/actionRequestAttributionV1').ActionRequestAttributionV1;
      projectLaunchContext?: ExecutionRunRuntimeCreateOptions['projectLaunchContext'];
    }>,
  ): Promise<ExecutionRunEnsureResult> {
    // A resumed launch registers its secrets in the Run's own store, as Start's does.
    return await runInExecutionRunTranscriptSecretScope(this.readRunTranscriptSecrets(runId), () => this.ensureInRunSecretScope(runId, params));
  }

  private async ensureInRunSecretScope(
    runId: string,
    params: Parameters<ExecutionRunHostBridge['ensure']>[1],
  ): Promise<ExecutionRunEnsureResult> {
    if (!params.admittedRun) await this.recoverRetainedRun(runId);
    if (params.admittedRun && this.runs.get(runId) !== params.admittedRun) {
      return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found', resumeFailureKind: 'indeterminate' };
    }
    const retainedRun = this.runs.get(runId);
    if (!params.continuationAfterRestart && (this.restoredRunWaits.has(runId)
      || (retainedRun?.interruptedInput && !this.controllers.has(runId)))) {
      return { ok: false, errorCode: 'execution_run_busy', error: 'Run is busy', resumeFailureKind: 'indeterminate' };
    }
    if (retainedRun && isSideQuestionForAnotherAccount(retainedRun, this.runtimeAccountId)) {
      // This Run can't resume here, so its waiting input shows as blocked instead of waiting forever.
      return { ok: false, ...SIDE_QUESTION_RUNNER_UNAVAILABLE, resumeFailureKind: 'permanent' };
    }
    this.ensurePermissionResponseTargetHandlerRegistered();
    const accountSnapshotResolver = Object.hasOwn(params, 'resolveAccountSettingsSnapshot')
      ? params.resolveAccountSettingsSnapshot
      : this.bindInvocationAccountSettingsSnapshot(params.projectLaunchContext?.ingress);
    const origin = retainedRun?.launch?.launchOrigin;
    const presetId = retainedRun?.launchProfileId;
    const host = this.sessionInteractionHost;
    const crewStart = (params.resume === true || params.resume === 'if_running') && origin?.kind === 'session' && origin.crewRowId && presetId
      && host && origin.sessionId === host.session.sessionId && retainedRun?.sessionId === origin.sessionId
      ? readRetainedCrewRunSetupV1(await host.readRetainedCrewRunStarts?.(params.signal) ?? undefined, origin.crewRowId, presetId)
      : undefined;
    const keptSetup = crewStart && !('ok' in crewStart) ? crewStart : undefined;
    if (keptSetup && retainedRun && this.runs.get(runId) === retainedRun
      && retainedRun.broughtStartContent !== keptSetup.content) {
      this.runs.set(runId, { ...retainedRun, broughtStartContent: keptSetup.content, startContentOmissions: keptSetup.omissions });
    }
    const startEnvironment = keptSetup?.environment ?? readResumedRunEnvironment(retainedRun, params);
    const resolution = await this.resolveExecutionRunProfileCatalog(this.runs.get(runId)?.backendTarget, runId, true);
    const runtimeSnapshot = this.bindExecutionRunRuntimeSnapshot(
      resolution,
      (opts) => this.createResumeExecutionRunRuntime({ ...opts,
        resolveAccountSettingsSnapshot: accountSnapshotResolver,
        ...(startEnvironment ? { startEnvironment } : {}),
        ...(params.projectLaunchContext ? { projectLaunchContext: params.projectLaunchContext } : {}) }),
    );
    try {
      const ensured = await ensureExecutionRun({
        runId,
        readDetachedTranscriptPublisher: this.readDetachedTranscriptPublisher.bind(this),
        params,
        runs: this.runs,
        controllers: this.controllers,
        budgetRegistry: this.budgetRegistry,
        finishRun: (id, next, result) => this.finishRun(id, next, result, undefined, params.pendingReturn),
        createRuntime: runtimeSnapshot.createRuntime,
        sendAcp: this.sendAcp,
        parentProvider: this.parentProvider,
        streamedTranscriptSession: this.streamedTranscriptSession,
        getPermissionRequestStore: this.resolvePermissionRequestStore.bind(this),
        getNowMs: this.getNowMs,
        writeActivityMarker: this.writeActivityMarker.bind(this),
        voiceAgentManager: this.voiceAgentManager,
        onPublicStateUpdated: this.emitPublicStateUpdated.bind(this),
        profileCatalog: resolution.profileCatalog,
        readNativeOfferedModel: resolution.readNativeOfferedModel,
        nativeModelRegistry: resolution.nativeModelRegistry,
        ...(params.boundedTurnFollows ? {} : {
          attachRetainedRunSessionInput: (attachParams) => this.attachRetainedRunSessionInput({
            ...attachParams, ...(params.reopenedForInput ? { reopenedForInput: params.reopenedForInput } : {}) }),
        }),
        registerRunOccurrence: (occurrenceParams) => this.registerRunOccurrence(occurrenceParams),
      });
      const notReopened = ensured.ok ? undefined : this.runs.get(runId);
      // Like a settled Run, one that did not reopen keeps nobody's sign-in.
      if (notReopened?.executionAuthorization && notReopened.status !== 'running' && !keptReviewAdmission(notReopened)) {
        const { executionAuthorization: _executionAuthorization, ...ended } = notReopened;
        this.runs.set(runId, ended);
      }
      return ensured;
    } finally {
      await runtimeSnapshot.releaseOwner();
    }
  }

  /**
   * Reconciles one exact Pending target named by the parent Session's durable
   * pending-version update. The Run registry is the only classification
   * authority. A failed registry read or transient resume failure leaves the rows queued.
   *
   * A return scheduled by this host uses its own Run state and skips ordinary-input recovery.
   * Returning all lost claims as unsent requires evidence from this process. On explicit Stop, the refused
   * rejoin input has that evidence. Other claims without local custody have an uncertain outcome.
   */
  async reconcilePendingExecutionRunTarget(runId: string, options?: Readonly<{ returnLostClaims?: ReturnLostClaims }>): Promise<void> {
    const returningWaitingInputs = options !== undefined;
    const retained = returningWaitingInputs ? undefined : await this.recoverRetainedRun(runId);
    // The durable wait owns the next input. Its replay opens the controller and
    // releases the queued messages after the interrupted turn is dispatched.
    if (!returningWaitingInputs && this.restoredRunWaits.has(runId)) return;
    const leaving = this.controllers.get(runId);
    const leavingRun = this.runs.get(runId);
    if (leaving && leavingRun?.runClass === 'bounded' && (
      (leaving.cancelled && leavingRun.status === 'running')
      || leavingRun.status === 'succeeded'
      || (leavingRun.status === 'cancelled' && leavingRun.terminalOccurrenceId !== undefined)
    )) {
      // Native shutdown must not hold the Session's ordered Home exchange.
      await leaving.terminalPromise;
      // A replacement occurrence takes its waiting inputs.
      if (this.runs.get(runId)?.status === 'running') return;
    }
    const reconcile = async () => {
      try {
        await this.reconcileExecutionRunPendingDeliveries(runId, retained === 'absent', options);
      } finally {
        for (const waiter of this.runStateChangeWaiters) waiter(runId);
      }
    };
    if (returningWaitingInputs) {
      await (this.sessionInteractionHost?.session.repeatUntilHomeAnswers?.(`execution-run-return:${runId}`, reconcile) ?? reconcile());
      return;
    }
    await reconcile();
  }

  private async reconcileExecutionRunPendingDeliveries(
    runId: string,
    absentFromRegistry: boolean,
    options?: Readonly<{ returnLostClaims?: ReturnLostClaims }>,
    releasePreparationBinding?: () => boolean,
  ): Promise<void> {
    const returningWaitingInputs = options !== undefined;
    const host = this.sessionInteractionHost?.session;
    if (
      !host?.listExecutionRunPendingDeliveryStatuses
      || !host.blockExecutionRunPendingDelivery
    ) return;

    const statuses = await host.listExecutionRunPendingDeliveryStatuses(runId);
    const returnLostClaims = options?.returnLostClaims;
    const stoppedClaims = typeof returnLostClaims === 'object' ? returnLostClaims : undefined;
    const queued = statuses.filter((entry) => entry.status === 'queued'
      || (returnLostClaims === true || stoppedClaims !== undefined) && entry.status === 'delivering'
        && host.hasPendingProviderInput?.(entry.localId) === false);
    const checkInHolds = statuses.filter((entry) => entry.deliveryStatus.status === 'blocked'
      && entry.deliveryStatus.reason === 'autonomous_check_in');
    if (queued.length === 0 && checkInHolds.length === 0) {
      releasePreparationBinding?.();
      return;
    }
    const target = this.runs.get(runId);
    // Start registers the Run here before returning. Home's public Run row can arrive later.
    if (target ? target.sessionId !== host.sessionId : absentFromRegistry && !this.controllers.has(runId)) {
      const cause = {
        v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
        code: 'execution_run_not_found', occurredAt: this.getNowMs(),
      } satisfies SessionRuntimeIssueV1;
      for (const entry of [...queued, ...checkInHolds]) await host.blockExecutionRunPendingDelivery(runId, entry.localId, cause);
      return;
    }
    const block = async (localId: string): Promise<void> => {
      // The sender reads the same reason beside the message as on the Run.
      const run = this.runs.get(runId);
      const cause = run?.status === 'running' ? undefined : run?.error?.runtimeIssueV1;
      await host.blockExecutionRunPendingDelivery!(runId, localId, ...(cause ? [cause] : []));
    };

    const isPositivelyUnavailable = (): boolean => {
      const run = this.runs.get(runId);
      if (!run || run.sessionId !== host.sessionId) return false;
      return this.isRunInputUnavailable(run, returningWaitingInputs);
    };

    // A report admitted while the starter worked keeps its original Pending action.
    const isLateReturn = (entry: typeof queued[number]) => entry.status === 'queued'
      && entry.requestedAction?.kind === 'enqueue' && entry.startedWorkReturnAdmitted === true;
    const isExplicitRecovery = (entry: typeof queued[number]) => entry.status === 'queued'
      && entry.requestedAction?.kind === 'recover_execution_run';
    const pendingRun = this.runs.get(runId);
    let waitingForNativeExit = false;
    let canWakeLater = false;
    let reportsHeld = false;
    if (pendingRun?.sessionId === host.sessionId && pendingRun.runClass === 'bounded') {
      const controller = this.controllers.get(runId) ?? null;
      const returnAction = resolveExecutionRunReturnAction(pendingRun, controller);
      const lifecycle = resolveExecutionRunLifecycle(pendingRun, controller).projection.state;
      if ((pendingRun.status === 'cancelled' || pendingRun.status === 'succeeded')
        && pendingRun.terminalOccurrenceId !== undefined && lifecycle !== 'unavailable'
        && queued.some(entry => isLateReturn(entry) || isQueuedRunPersonMessage(entry))) {
        const held = await this.readRunWorkerReportHold(pendingRun);
        if (held === undefined || this.reportPublicationShutdown.signal.aborted) return;
        reportsHeld = held;
      }
      if (this.runs.get(runId) !== pendingRun || (this.controllers.get(runId) ?? null) !== controller) return;
      if (lifecycle === 'recoverable_with_input') {
        const recovery = queued.find(isExplicitRecovery)
          ?? (reportsHeld && queued.some(isQueuedRunPersonMessage)
            ? queued.find(entry => isQueuedRunPersonMessage(entry) || isLateReturn(entry))
            : !reportsHeld && returnAction.kind === 'recover_execution_run' ? queued.find(isLateReturn) : undefined);
        if (recovery) {
          for (const entry of queued) {
            if (entry.status === 'queued' && !isExplicitRecovery(entry)
                && !(reportsHeld && isQueuedRunPersonMessage(entry))
                && !((reportsHeld || returnAction.kind === 'recover_execution_run') && isLateReturn(entry))) await block(entry.localId);
          }
          if (releasePreparationBinding && !releasePreparationBinding()) return;
          this.attachBoundedRunRecoveryInput(runId, recovery, pendingRun.sidechainId, reportsHeld);
          return;
        }
      }
      if ((releasePreparationBinding && !releasePreparationBinding()) || this.boundedRecoveryInputs.has(runId)) return;
      // An unconfirmed exit keeps the previous controller registered and only its recoveries waiting.
      waitingForNativeExit = returnAction.kind === 'recovering';
      // Asked without the controller that is leaving: after its exit, a failed or stopped Run can be woken too.
      canWakeLater = resolveExecutionRunLifecycle(pendingRun, null).projection.state === 'recoverable_with_input';
    }
    let shouldBlock = isPositivelyUnavailable();
    const run = this.runs.get(runId);
    if (
      !shouldBlock
      && queued.length > 0
      && !returningWaitingInputs
      && run
      && run.sessionId === host.sessionId
      // A starting one-shot Run has no Agent yet; its own start attaches the queue.
      && run.runClass !== 'bounded'
      && !this.reopeningPendingInput.has(runId)
      && !this.controllers.has(runId)
    ) {
      // Recheck input admission inside Ensure after its asynchronous preparation.
      // Only an explicit caller may recover a terminal checkpoint.
      const ensureResult = await this.ensure(runId, { resume: 'if_running', pendingReturn: 'caller' });
      // The existing backend ensure owner may positively prove that this
      // retained occurrence cannot resume. Guard that result with the same Run
      // object and the absence of a controller so a concurrent/superseding
      // resume never turns into a false terminal classification. Unknown and
      // transport failures remain queued for the ordinary recovery path.
      const retainedRunStillCurrent = this.runs.get(runId) === run;
      shouldBlock = isPositivelyUnavailable()
        || (
          !ensureResult.ok
          && ensureResult.resumeFailureKind === 'permanent'
          && retainedRunStillCurrent
          && !this.controllers.has(runId)
        );
    }

    if (!shouldBlock) return;
    for (const entry of [...queued, ...checkInHolds]) {
      if ((waitingForNativeExit && (isExplicitRecovery(entry) || isLateReturn(entry)))
        || (reportsHeld && (isQueuedRunPersonMessage(entry) || isLateReturn(entry)))
        // A hold waits for the person. Their Continue can still wake this Run with it.
        || (canWakeLater && entry.deliveryStatus.status === 'blocked' && entry.requestedAction?.kind === 'recover_execution_run')) continue;
      if (stoppedClaims && entry.status === 'delivering' && entry.localId !== stoppedClaims.reopenedLocalId) {
        await host.blockExecutionRunPendingDelivery(runId, entry.localId, undefined, 'delivery_outcome_uncertain');
      } else {
        await block(entry.localId);
      }
    }
  }

  private refuseInputOutsideTokenLimits(runId: string, input: ExecutionRunAdmittedPendingInputV1) {
    const run = this.runs.get(runId);
    return run ? refuseExecutionRunInputOutsideTokenLimits(run, input.inputAdmissionReceipt) : null;
  }

  /** Returned work goes on with what it was started for, never above the Run's present permission or its sender's limit. */
  private readReturnedWorkCeiling(run: ExecutionRunState, startedWith?: SessionInputCausalPermissionAuthorityV1) {
    const work = narrowWorkAuthority(startedWith ?? readExecutionRunWorkAuthority(run, undefined), executionRunPermissionIntentV1(run.permissionMode));
    return (run.launch?.workLimitedBySender
      ? narrowWorkAuthority(work, readExecutionRunWorkAuthority(run, run.launch.workPermissionAuthority).admittedPermissionCeiling)
      : work).admittedPermissionCeiling;
  }

  /** A Run this computer can't read right now decides nothing: its returned work waits for the next try. */
  private readRunForReturnedWork(runId: string): ExecutionRunState {
    const run = this.runs.get(runId);
    if (!run) throw new Error('Run is not loaded');
    return run;
  }

  /** The Run's verified starter uses its permission for direct input. A helper's returned answer goes on with the Run's own work. */
  private async readRunStarterPermissionCeiling(
    runId: string,
    request: SessionInputRequest,
    receipt: SessionInputAdmissionReceiptV1,
    localId: string,
  ) {
    // Home verified that this computer returned the answer. The request itself still names the lower limit.
    const returned = receipt.issuer === 'authenticatedMachine' ? receipt.startedWorkReturn : undefined;
    if (returned?.kind === 'session') {
      const child = await findStartedSessionReturnSource(runId, localId, receipt, request.v === 1 ? request.returnedAnswer : undefined);
      const run = this.readRunForReturnedWork(runId);
      // Without a match the Session's own permission would count, which can be wider than the Run's.
      if (!child || run.sessionId !== returned.sessionId || !this.sameWorkerReturnRequester(run, undefined,
        child.actionRequestAttributionV1?.requester?.accountId ?? this.runtimeAccountId)) return 'refused' as const;
      return this.readReturnedWorkCeiling(run, child.causalPermissionAuthority);
    }
    const run = returned ? this.readRunForReturnedWork(runId) : this.runs.get(runId);
    if (run && returned?.kind === 'execution_run' && returned.sessionId === run.sessionId) {
      return readExecutionRunWorkAuthority(run, run.launch?.workPermissionAuthority).admittedPermissionCeiling;
    }
    if (returned?.kind === 'workflow_run') {
      if (!run || request.v !== 1 || !this.readAdmittedWorkflowReturn(runId, { localId, inputAdmissionReceipt: receipt,
        actionRequestAttributionV1: request.actionRequestAttributionV1 }, request.returnedAnswer)) {
        return 'refused' as const;
      }
      return this.readReturnedWorkCeiling(run);
    }
    if (!run?.personStarterAccountId
      || (receipt.issuer !== 'authenticatedAccount' && receipt.issuer !== 'authenticatedMachine')
      || receipt.verifiedPresentUser !== true || receipt.sessionRelationship !== 'owner'
      || receipt.actorAccountId !== run.personStarterAccountId
      || receipt.admittedTarget?.sessionId !== run.sessionId
      || request.v !== 1 || request.caller?.kind === 'plugin') {
      return undefined;
    }
    return executionRunPermissionIntentV1(run.permissionMode);
  }

  /** One exact claimed recovery input; controller creation and dispatch remain in send. */
  private attachBoundedRunRecoveryInput(
    runId: string, status: Readonly<{ localId: string; startedWorkReturnAdmitted?: true }>, sidechainId: string, afterPersonStop: boolean,
  ): void {
    const { localId, startedWorkReturnAdmitted } = status;
    const session = this.sessionInteractionHost?.session;
    if (!session?.bindExecutionRunPendingInput) return;
    const existing = this.boundedRecoveryInputs.get(runId);
    if (existing) { existing.consumer?.wake(); return; }
    const entry: { localId: string; startedWorkReturnAdmitted?: true; consumer?: ExecutionRunPendingInputConsumer } = {
      localId, ...(startedWorkReturnAdmitted ? { startedWorkReturnAdmitted } : {}),
    };
    this.boundedRecoveryInputs.set(runId, entry);
    let observe: (outcome: SessionProviderInputOutcome) => void = () => {};
    const isCurrent = () => !this.disposePromise && this.boundedRecoveryInputs.get(runId) === entry;
    const retireRecoveryInput = () => {
      if (!isCurrent()) return;
      this.boundedRecoveryInputs.delete(runId);
      void entry.consumer?.dispose();
      // The recovered Run takes further messages through its ordinary Pending binding.
      const controller = this.controllers.get(runId);
      if (controller?.kind === 'backend' && controller.boundedInput && !controller.cancelled) {
        this.attachBoundedRunSessionInput(runId, controller, false);
      }
    };
    const refuseRecoveryInput = (refusedLocalId: string, code: string) => {
      this.endWaitsForRefusedInput(runId, refusedLocalId, code);
      if (refusedLocalId === localId) retireRecoveryInput();
    };
    let claimedRecoveryInput = false;
    const consumer = createExecutionRunPendingInputConsumer({
      recipient: { kind: 'execution_run', runId }, sidechainId,
      bindPendingInput: binding => session.bindExecutionRunPendingInput!({
        ...binding,
        consume: (input, waitingBeforeClaim) => {
          const consumed = binding.consume(input, waitingBeforeClaim);
          if (consumed && input.localId === localId) claimedRecoveryInput = true;
          return consumed;
        },
        foregroundState: () => claimedRecoveryInput ? 'active_unsteerable' : binding.foregroundState(),
      }),
      homeRefused: this.homeRefused.signal,
      isCurrent,
      getMetadataSnapshot: () => session.getMetadataSnapshot(),
      readPermissionCeiling: (request, receipt, localId) => this.readRunStarterPermissionCeiling(runId, request, receipt, localId),
      readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: false }),
      refuseInput: (input) => this.refuseInputOutsideTokenLimits(runId, input),
      ...(afterPersonStop && startedWorkReturnAdmitted ? {
        holdInput: async (input: ExecutionRunAdmittedPendingInputV1) => {
          const run = this.runs.get(runId);
          return run !== undefined && input.localId === localId
            && input.inputAdmissionReceipt?.issuer === 'authenticatedMachine'
            && input.inputAdmissionReceipt.startedWorkReturn !== undefined
            && await this.readRunWorkerReportHold(run, { claimedReport: true }) === true;
        },
        onHeldInputReturned: retireRecoveryInput,
      } : {}),
      onClaimRefused: refuseRecoveryInput,
      onInputRefused: (outcome) => refuseRecoveryInput(outcome.localId, outcome.diagnostic.code),
      rejoinAfterPreparationWait: async (stillWaiting) => {
        // Keep this binding visible to Stop until the current Home queue can be handed over.
        await this.reconcileExecutionRunPendingDeliveries(runId, false, undefined, () => {
          if (!stillWaiting()) return false;
          retireRecoveryInput();
          return true;
        }).catch(error => {
          if (stillWaiting()) retireRecoveryInput();
          logger.debug('[EXECUTION RUN] Could not rejoin Pending after preparation wait', { runId, error });
        });
      },
      delivery: {
        subscribeProviderInputOutcomes: handler => { observe = handler; return () => { observe = () => {}; }; },
        deliver: async (input, signal) => {
          const action = input.pendingRequestedAction?.kind;
          if (input.localId !== localId || action !== 'recover_execution_run' && action !== 'enqueue') {
            return { status: 'rejected_before_effect', reason: 'provider_unavailable_before_acceptance',
              diagnostic: { code: 'execution_run_not_allowed', severity: 'error' }, retryable: false };
          }
          const receipt = input.inputAdmissionReceipt;
          const authority = readSessionInputAuthority(input.meta, 'stored');
          const returnedAnswer = authority?.v === 1 ? authority.returnedAnswer : undefined;
          let reporting = findExecutionRunReturnSource(this.runs, runId, input.localId, receipt, returnedAnswer);
          // Home may claim a return before this replacement host has restored its producer.
          const returnedRun = receipt?.issuer === 'authenticatedMachine' ? receipt.startedWorkReturn : undefined;
          if (!reporting && returnedRun?.kind === 'execution_run' && returnedRun.localId === input.localId) {
            await this.recoverRetainedRun(returnedRun.runId);
            reporting = findExecutionRunReturnSource(this.runs, runId, input.localId, receipt, returnedAnswer);
          }
          const sessionReturn = receipt?.issuer === 'authenticatedMachine' && receipt.startedWorkReturn?.kind === 'session'
            ? await findStartedSessionReturnSource(runId, localId, receipt, returnedAnswer) : undefined;
          const workflowReturn = this.readAdmittedWorkflowReturn(runId, input, returnedAnswer);
          const returnedWork = reporting ?? sessionReturn ?? workflowReturn;
          const run = this.runs.get(runId);
          const personFollowingStop = afterPersonStop && isVerifiedRunPersonInput(receipt);
          if ((!returnedWork && (startedWorkReturnAdmitted || (action === 'enqueue' && !personFollowingStop)))
            || (returnedWork && (!run || (!afterPersonStop
              && resolveExecutionRunReturnAction(run, this.controllers.get(runId) ?? null).kind !== 'recover_execution_run')))) {
            return { status: 'rejected_before_effect', reason: 'provider_unavailable_before_acceptance',
              diagnostic: { code: 'execution_run_not_allowed', severity: 'error' }, retryable: false };
          }
          const admitted = readAdmittedHappierStructuredInputV1FromMeta(input.meta);
          if (admitted.status === 'invalid') {
            return { status: 'rejected_before_effect', reason: 'provider_rejected_before_acceptance',
              diagnostic: { code: 'session_structured_input_invalid', severity: 'error' }, retryable: false };
          }
          const structuredInput = admitted.status === 'admitted' ? admitted.structuredInput : undefined;
          const acceptance = consumer.awaitAcceptedUserAnchor(localId);
          // Begin observation only after this input is claimed. A queued row
          // correctly reads not_accepted and must not retire its binding early.
          void acceptance.then(outcome => {
            if (outcome !== 'unknown') retireRecoveryInput();
          });
          const admittedAuthority = readSessionInputCausalPermissionAuthorityV1(input.meta, 'stored');
          const causalPermissionAuthority = admittedAuthority && withWorkSource(admittedAuthority,
            sessionReturn?.causalPermissionAuthority?.sourceAuthority ?? reporting?.launch?.workPermissionAuthority?.sourceAuthority);
          const result = await this.takeTurn(runId, { message: input.content.text, localInputId: localId, resume: true, signal,
            requestLocalId: returnedAnswer?.meantFor ? undefined
              : workflowReturn?.requestLocalId ?? sessionReturn?.requestLocalId ?? readRetainedExecutionRunStarter(reporting)?.requestLocalId,
            ...(returnedWork ? { admittedRun: run } : {}),
            ...(structuredInput ? { structuredInput } : {}),
            ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}),
            requestedBy: input.actionRequestAttributionV1 ?? 'not_named',
            senderLimits: input.inputAdmissionReceipt?.callerInputConstraints,
            pendingInput: { input, acceptance, observe: outcome => observe(outcome) },
          });
          if (!result.ok) return { status: 'rejected_before_effect',
            reason: result.errorCode === 'session_input_cancelled' ? 'host_retired_before_dispatch' : 'provider_unavailable_before_acceptance',
            diagnostic: { code: result.errorCode ?? 'execution_run_failed', message: result.error, severity: 'error' }, retryable: false };
          return { status: 'admitted' };
        },
      },
    });
    entry.consumer = consumer;
  }


  async ensureOrStart(params: Readonly<{
    runId?: string | null;
    start?: ExecutionRunManagerStartParams;
    resume?: boolean;
    causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  }>): Promise<
    | { ok: true; runId: string; created: false }
    | (ExecutionRunStartResult & { ok: true; created: true })
    | { ok: false; errorCode?: string; error: string; details?: Extract<ExecutionRunEnsureResult, { ok: false }>['details'] }
  > {
    const runId = typeof params.runId === 'string' ? params.runId.trim() : '';
    if (runId) {
      const ensured = await this.ensure(runId, {
        resume: params.resume,
        ...(params.causalPermissionAuthority
          ? { causalPermissionAuthority: params.causalPermissionAuthority }
          : {}),
      });
      if (!ensured.ok) return { ok: false, error: ensured.error ?? 'Ensure failed',
        ...(ensured.errorCode ? { errorCode: ensured.errorCode } : {}),
        ...(ensured.details ? { details: ensured.details } : {}) };
      return { ok: true, runId, created: false };
    }

    if (!params.start) return { ok: false, error: 'Missing start params', errorCode: 'execution_run_invalid_action_input' };
    const started = await this.start(params.start);
    return { ok: true, ...started, created: true };
  }

  async startTurnStream(
    runId: string,
    params: Readonly<{
      message: string;
      displayMessage?: string;
      images?: readonly import('@happier-dev/protocol/execution/runs/streaming').ExecutionRunVoiceTurnImage[];
      speechSegmentTargetChars?: number;
      resume?: boolean;
      userTranscript?: ExecutionRunUserTranscriptDirective;
      causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
      requestedBy?: ExecutionRunRequestedBy;
    }>,
  ): Promise<{ ok: true; streamId: string } | { ok: false; errorCode: string; error: string }> {
    if (!this.runs.has(runId)) await this.recoverRetainedRun(runId);
    if (params.resume === true) {
      const ensured = await this.ensure(runId, {
        resume: true,
        ...(params.causalPermissionAuthority
          ? { causalPermissionAuthority: params.causalPermissionAuthority }
          : {}),
      });
      if (!ensured.ok) return { ok: false, errorCode: ensured.errorCode ?? 'execution_run_failed', error: ensured.error ?? 'Ensure failed' };
    }
    const requester = resolveExecutionRunRequester(params.requestedBy ?? 'not_named',
      this.runs.get(runId)?.launch?.actionRequestAttributionV1, this.runtimeAccountId);
    return startVoiceAgentTurnStream({
      runId,
      params: {
        message: params.message,
        images: params.images,
        ...(params.speechSegmentTargetChars !== undefined
          ? { speechSegmentTargetChars: params.speechSegmentTargetChars }
          : {}),
        ...(typeof params.displayMessage === 'string' ? { displayMessage: params.displayMessage } : {}),
        ...(params.userTranscript ? { userTranscript: params.userTranscript } : {}),
        ...(params.causalPermissionAuthority
          ? { causalPermissionAuthority: params.causalPermissionAuthority }
          : {}),
        ...(requester ? { actionRequestAttributionV1: requester } : {}),
      },
      runs: this.runs,
      controllers: this.controllers,
      voiceAgentManager: this.voiceAgentManager,
      transcriptWriter: this.transcriptWriter
        ? {
            ...(this.transcriptWriter.appendUserTextCommitted
              ? { appendUserTextCommitted: this.transcriptWriter.appendUserTextCommitted }
              : {}),
            ...(this.transcriptWriter.appendAssistantTextCommitted
              ? { appendAssistantTextCommitted: this.transcriptWriter.appendAssistantTextCommitted }
              : {}),
            commitVoiceAgentTranscriptTurn: this.transcriptWriter.commitVoiceAgentTranscriptTurn,
          }
        : null,
    });
  }

  async readTurnStream(
    runId: string,
    params: Readonly<{ streamId: string; cursor: number; maxEvents?: number; waitForEvents?: boolean; signal?: AbortSignal }>,
  ): ReturnType<typeof readVoiceAgentTurnStream> {
    return readVoiceAgentTurnStream({
      runId,
      params,
      runs: this.runs,
      controllers: this.controllers,
      voiceAgentManager: this.voiceAgentManager,
      transcriptWriter: this.transcriptWriter
        ? {
            ...(this.transcriptWriter.appendUserTextCommitted
              ? { appendUserTextCommitted: this.transcriptWriter.appendUserTextCommitted }
              : {}),
            ...(this.transcriptWriter.appendAssistantTextCommitted
              ? { appendAssistantTextCommitted: this.transcriptWriter.appendAssistantTextCommitted }
              : {}),
            commitVoiceAgentTranscriptTurn: this.transcriptWriter.commitVoiceAgentTranscriptTurn,
          }
        : null,
      writeActivityMarker: this.writeActivityMarker.bind(this),
      getNowMs: this.getNowMs,
    });
  }

  async commitUserTranscript(
    runId: string,
    params: Readonly<{ text: string; displayText?: string; localId: string }>,
  ): Promise<{ ok: true } | { ok: false; errorCode: string; error: string }> {
    return await commitVoiceAgentUserTranscript({
      runId,
      text: params.text,
      ...(typeof params.displayText === 'string' ? { displayText: params.displayText } : {}),
      localId: params.localId,
      runs: this.runs,
      controllers: this.controllers,
      transcriptWriter: this.transcriptWriter
        ? {
            ...(this.transcriptWriter.appendUserTextCommitted
              ? { appendUserTextCommitted: this.transcriptWriter.appendUserTextCommitted }
              : {}),
            ...(this.transcriptWriter.appendAssistantTextCommitted
              ? { appendAssistantTextCommitted: this.transcriptWriter.appendAssistantTextCommitted }
              : {}),
            commitVoiceAgentTranscriptTurn: this.transcriptWriter.commitVoiceAgentTranscriptTurn,
          }
        : null,
    });
  }

  async cancelTurnStream(
    runId: string,
    params: Readonly<{ streamId: string }>,
  ): Promise<{ ok: true } | { ok: false; errorCode: string; error: string }> {
    return cancelVoiceAgentTurnStream({
      runId,
      params,
      runs: this.runs,
      controllers: this.controllers,
      voiceAgentManager: this.voiceAgentManager,
    });
  }

  async cancelCurrentTurn(
    runId: string,
    params: Readonly<{ occurrenceId: string; turnId: string; stoppedByPerson?: boolean }>,
  ): Promise<import('@happier-dev/protocol').ExecutionRunCancelTurnResponse> {
    const { result, queuedPersonMessageCount } = await this.cancelCurrentTurnWithWaitingCount(runId, params);
    return result.ok && queuedPersonMessageCount > 0 ? { ...result, queuedPersonMessageCount } : result;
  }

  private async cancelCurrentTurnWithWaitingCount(
    runId: string,
    params: Readonly<{ occurrenceId: string; turnId: string; stoppedByPerson?: boolean }>,
  ): Promise<Readonly<{
    result: import('@happier-dev/protocol').ExecutionRunCancelTurnResponse;
    queuedPersonMessageCount: number;
  }>> {
    if (!this.runs.has(runId)) await this.recoverRetainedRun(runId);
    const run = this.runs.get(runId);
    // Asked before cancelling, because the waiting inputs can advance as soon as the turn ends.
    // The count only informs the person: a slow or absent Home must not hold up the Stop.
    let queuedPersonMessageCount = 0;
    if (run?.status === 'running' && run.terminalOccurrenceId) {
      void this.sessionInteractionHost?.session.listExecutionRunPendingDeliveryStatuses?.(runId).then(rows => {
        queuedPersonMessageCount = rows.filter(isQueuedRunPersonMessage).length;
      }, () => {});
    }
    const controller = this.controllers.get(runId);
    const inputStore = controller?.kind === 'backend' ? controller.currentInputPermissionRequestStore?.store : undefined;
    let stopWaitedRuns: (() => void) | undefined;
    const result = await cancelCurrentExecutionRunTurn({
      onPersonStopRequested: () => { stopWaitedRuns = this.captureCurrentRunWaits(runId, params.turnId); },
      runId,
      ...params,
      runs: this.runs,
      controllers: this.controllers,
      occurrenceReader: this.runOccurrenceWitnesses.reader,
    });
    if (result.ok) {
      stopWaitedRuns?.();
      if (run && run.sessionId !== null) await this.settleRunRequests(run, inputStore, result);
    }
    return { result, queuedPersonMessageCount };
  }

  async stop(
    runId: string,
    admittedRun?: ExecutionRunState,
    options?: Readonly<{ stoppedByPerson: boolean }>,
  ): ReturnType<typeof stopExecutionRun> {
    const controller = this.controllers.get(runId);
    if (admittedRun?.status === 'running' && admittedRun.terminalOccurrenceId
      && this.runs.get(runId) === admittedRun
      && !(controller?.kind === 'backend' && controller.backend.stopBorrowedTurn)) {
      const turns = this.projectInputTurns(admittedRun, this.controllers.get(runId));
      if (turns?.current?.state === 'active') {
        const { result: stopped, queuedPersonMessageCount } = await this.cancelCurrentTurnWithWaitingCount(runId, {
          occurrenceId: turns.occurrenceId, turnId: turns.current.turnId, stoppedByPerson: options?.stoppedByPerson,
        });
        if (stopped.ok || stopped.errorCode === 'execution_run_turn_not_active') {
          return { ok: true, ...(queuedPersonMessageCount > 0 ? { queuedPersonMessageCount } : {}) };
        }
        if (stopped.errorCode !== 'execution_run_cancel_unsupported') return stopped;
      } else if (admittedRun.runClass === 'bounded' || this.hasUnsettledRunInput(runId)) {
        return { ok: true };
      }
    }
    const stopWaitedRuns = options?.stoppedByPerson ? this.captureCurrentRunWaits(runId) : undefined;
    const result = await this.stopWithIntent(runId, 'explicit_stop', admittedRun, options?.stoppedByPerson);
    if (result.ok) stopWaitedRuns?.();
    return result;
  }

  private async stopWithIntent(
    runId: string, intent: 'explicit_stop' | 'dispose' | 'session_closed', admittedRun?: ExecutionRunState, stoppedByPerson?: boolean,
  ): ReturnType<typeof stopExecutionRun> {
    return await runInExecutionRunTranscriptSecretScope(this.readRunTranscriptSecrets(runId), () => this.stopInRunSecretScope(runId, intent, admittedRun, stoppedByPerson));
  }

  private async stopInRunSecretScope(
    runId: string, intent: 'explicit_stop' | 'dispose' | 'session_closed', admittedRun?: ExecutionRunState, stoppedByPerson?: boolean,
  ): ReturnType<typeof stopExecutionRun> {
    if (!admittedRun) await this.recoverRetainedRun(runId);
    if (admittedRun && this.runs.get(runId) !== admittedRun) {
      return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
    }
    const waiting = this.restoredRunWaits.get(runId);
    waiting?.lifetime.abort();
    const cancelRetainedWait = intent !== 'dispose' && (waiting || this.runs.get(runId)?.interruptedInput);
    const pending = this.reportPublications.get(runId);
    const run = this.runs.get(runId);
    // A long-lived helper can still return a finished turn when stopped. Interrupt any
    // file publication already in progress, while leaving its final Task return free to keep files.
    const stopping = this.reportArtifacts && run?.status === 'running'
      ? pending ?? (run.runClass === 'long_lived' && run.settleSavedTask ? undefined : new AbortController())
      : undefined;
    const reportStopRun = intent !== 'dispose' && stopping ? run : undefined;
    if (stopping) {
      this.reportPublications.set(runId, stopping);
      if (reportStopRun) stopping.abort(explicitExecutionRunReportStop);
      else abortExecutionRunReportPublication(stopping);
    }
    try {
      const recoveryInput = this.boundedRecoveryInputs.get(runId);
      const alreadyFinishedReturn = intent === 'explicit_stop' && this.runs.get(runId)?.status === 'succeeded'
        && recoveryInput?.startedWorkReturnAdmitted === true;
      if (!alreadyFinishedReturn) {
        await recoveryInput?.consumer?.dispose();
        const session = this.sessionInteractionHost?.session;
        if (recoveryInput && intent === 'explicit_stop' && session?.blockExecutionRunPendingDelivery) {
          // Keep the retired binding until the Home has handled its input, including across a reconnect.
          const block = async () => { await session.blockExecutionRunPendingDelivery!(runId, recoveryInput.localId); };
          void (session.repeatUntilHomeAnswers?.(`execution-run-stop:${runId}:${recoveryInput.localId}`, block) ?? block())
            .catch(() => undefined)
            .finally(() => {
              if (this.boundedRecoveryInputs.get(runId) === recoveryInput) this.boundedRecoveryInputs.delete(runId);
            });
        } else {
          this.boundedRecoveryInputs.delete(runId);
        }
      }
      const controller = this.controllers.get(runId);
      if (controller?.kind === 'backend' && controller.delegatedTurn && !this.terminalMarkerWritePromises.has(runId)) {
        const custody = controller.delegatedTurn;
        const childId = await custody.admission;
        if (childId && this.runs.get(childId)?.status === 'running') {
          const stopped = await this.stopWithIntent(childId, intent);
          if (!stopped.ok) return stopped;
        }
        await custody.settled;
      }
      // Releasing the controller also retires its rejoin binding. Carry its exact
      // before-effect refusal into the existing terminal Pending return.
      const pendingReturn = intent === 'session_closed' ? 'before_close'
        : intent === 'explicit_stop' && run?.runClass === 'long_lived'
          ? { reopenedLocalId: this.reopeningPendingInput.get(runId)?.localId } : undefined;
      const result = await stopExecutionRun({
        runId,
        intent: intent === 'session_closed' ? 'explicit_stop' : intent,
        ...(stoppedByPerson ? {
          personStop: { recordTranscript: async (run, turnId, emittedAtMs) => {
            const session = this.sessionInteractionHost?.session;
            if (session?.sessionId !== run.sessionId) return;
            await commitRuntimeTurnCancellationMarker({
              session: {
                sessionId: session.sessionId,
                enqueueAgentMessageCommitted: (provider, body, options) => session.enqueueAgentMessageCommitted(
                  provider, { ...body, sidechainId: run.sidechainId }, { ...options, awaitDelivery: false },
                ),
              },
              provider: this.parentProvider,
              event: { kind: 'turn-cancelled', turnId, cause: 'user', emittedAtMs },
            });
          } },
        } : {}),
        reportStopRun,
        runs: this.runs,
        controllers: this.controllers,
        terminalMarkerWritePromises: this.terminalMarkerWritePromises,
        voiceAgentManager: this.voiceAgentManager,
        getNowMs: this.getNowMs,
        finishRun: (id, status, result, meta) =>
          this.finishRun(id, status, result, meta, pendingReturn),
        onPublicStateUpdated: (updatedRunId) => this.emitPublicStateUpdated(updatedRunId),
        ...(intent === 'explicit_stop' ? {
          onSessionInputReleased: () => this.sessionInteractionHost?.session.settleStoppedExecutionRunPendingInput?.(runId),
        } : {}),
        ...(intent === 'session_closed' ? {} : {
          onStopped: async (run: ExecutionRunState) => await this.emitLifecycleHookEvent({
            eventId: 'executionRun.stopped',
            runId,
            payload: { sessionId: run.sessionId, runId, reason: 'user' },
          }),
        }),
      });
      if (result.ok && cancelRetainedWait) {
        await this.retainedRunWaitRecovery?.cancel(runId).catch(() => {
          logger.warnLocalFile('[EXECUTION RUN] Could not cancel retained limit wait', { runId });
        });
      }
      return result;
    } finally {
      if (stopping && !pending) this.reportPublications.delete(runId);
    }
  }

  async releaseCompletedWorkflowRuns(workflowRunId: string, accountId: string): Promise<void> {
    const releases: Promise<boolean>[] = [];
    for (const run of this.runs.values()) {
      if (run.status === 'running' && run.sessionId === null && run.originWorkflowRunId === workflowRunId
        && (run.admittedAccountId ?? run.requesterWorkAttributionV1?.accountId) === accountId) {
        releases.push(this.settleIdleResumableRun(run.runId, 'finish'));
      }
    }
    await Promise.all(releases);
  }

  private async settleIdleResumableRun(runId: string, disposition: 'host_shutdown' | 'finish' | 'session_closed'): Promise<boolean> {
    const controller = this.controllers.get(runId);
    if (controller && (controller.kind !== 'backend' || controller.turnInFlight)) return false;
    if (this.runs.get(runId)?.retentionPolicy !== 'resumable') return false;
    // Native completion can precede its host-owned structured publication.
    if (controller) await joinFinishedTurnPublication(controller);
    const run = this.captureRetainedState(runId);
    if (run?.status !== 'running' || run.retentionPolicy !== 'resumable'
      || this.controllers.get(runId) !== controller || controller?.cancelled) return false;

    if (disposition === 'host_shutdown' && isRestingExecutionRunAfterHostLoss(run)) {
      if (controller) {
        cancelExecutionRunController(controller);
        await settleExecutionRunController({ runId, controller, controllers: this.controllers });
        if (this.controllers.has(runId)) return true;
      }
      await this.enqueueMarkerWrite(runId, () => releaseRetainedExecutionRunHost(run));
      return true;
    }
    if (isExecutionRunActive(run) || !isExecutionRunResultSettled(run)) return false;

    // Close native custody while keeping the result and exact resume identity.
    if (controller) cancelExecutionRunController(controller);
    try {
      const sessionClosed = disposition === 'session_closed';
      await this.finishRun(runId, {
        // A succeeded long-lived Run still takes ordinary input.
        status: sessionClosed ? 'cancelled' : 'succeeded', finishedAtMs: this.getNowMs(), summary: run.summary,
      }, { output: run.latestToolResult }, run.structuredMeta, sessionClosed ? 'before_close' : undefined);
    } finally {
      if (controller) await settleExecutionRunController({ runId, controller, controllers: this.controllers });
    }
    return true;
  }

  async dispose(reason: ExecutionRunHostDisposeReason = 'host_shutdown', endOpenRuns?: true): Promise<void> {
    if (this.disposePromise) {
      return await this.disposePromise;
    }

    abortExecutionRunReportPublication(this.reportPublicationShutdown);
    this.unsubscribeRetainedRunExpiry();
    this.unsubscribeHomeConnection?.();
    this.retainedRunWaitRecovery?.signal?.removeEventListener('abort', this.retireDetachedRunWaits);
    this.disposePromise = (async () => {
      const shuttingDown = reason === 'host_shutdown' || endOpenRuns === true;
      if (shuttingDown) {
        this.retireDetachedRunWaits();
        for (const wait of this.restoredRunWaits.values()) wait.lifetime.abort();
      }
      const recoveryInputs = [...this.boundedRecoveryInputs.values()];
      this.boundedRecoveryInputs.clear();
      await Promise.all(recoveryInputs.map(entry => entry.consumer?.dispose()));
      // Every host reads the resting Runs of this computer; ending a host leaves those of other owners alone.
      const session = this.sessionInteractionHost?.session;
      const ownSessionId = session?.sessionId ?? null;
      const requesterAccountId = session?.ownAccountId ?? undefined;
      if (endOpenRuns && ownSessionId !== null && requesterAccountId) {
        // A replacement may never have loaded the Runs released by the last host.
        await reconcileRetainedExecutionRunRecords({
          nowMs: this.getNowMs(),
          scope: { sessionId: ownSessionId, requesterAccountId },
          onReconciled: (record, resting) => {
            if (resting) this.mergeRetainedRun(record, resting);
          },
        }).catch(() => logger.warn('[ExecutionRun] Could not reconcile retained Runs at Session close'));
      }
      const runningRunIds = [...this.runs.values()]
        .filter((run) => run.status === 'running' && (this.controllers.has(run.runId)
          || run.sessionId === ownSessionId || !isRestingExecutionRunAfterHostLoss(run)))
        .map((run) => run.runId);

      await Promise.allSettled(runningRunIds.map(async (runId) => {
        const run = this.runs.get(runId);
        const controller = this.controllers.get(runId);
        const closingRun = endOpenRuns === true && ownSessionId !== null && run?.sessionId === ownSessionId
          && isExecutionRunInRequesterAccountScope(run, requesterAccountId, run.admittedAccountId ?? run.personStarterAccountId);
        // Keep the checkpoint and scheduler intent for the replacement host to reconcile.
        if (shuttingDown && run?.sessionId === null && run.interruptedInput) {
          if (controller) await settleExecutionRunController({ runId, controller, controllers: this.controllers });
          return;
        }
        // Merely reading a retained Run does not take custody of it.
        if (shuttingDown && !closingRun && await this.recoverRetainedRun(runId) === 'resting') return;
        if (!await this.settleIdleResumableRun(runId, closingRun ? 'session_closed' : shuttingDown ? 'host_shutdown' : 'finish')) {
          await this.stopWithIntent(runId, closingRun ? 'session_closed' : shuttingDown ? 'dispose' : 'explicit_stop');
        }
      }));

      const remainingControllers = [...this.controllers.entries()];
      await Promise.allSettled(remainingControllers.map(async ([runId, ctrl]) => {
        if (this.controllers.get(runId) !== ctrl) return;
        cancelExecutionRunController(ctrl);
        this.budgetRegistry?.releaseExecutionRun(runId);
        if (ctrl.kind === 'voice_agent') {
          try {
            await this.voiceAgentManager.stop({ voiceAgentId: ctrl.voiceAgentId });
          } catch {
            // best effort
          }
        }
        await settleExecutionRunController({
          runId,
          controller: ctrl,
          controllers: this.controllers,
        });
      }));

      try {
        await this.voiceAgentManager.dispose();
      } catch {
        // best effort
      }

      this.unregisterPermissionStoreHandlers?.();
      this.unregisterPermissionStoreHandlers = null;
      this.permissionResponseTargetStore = null;
      await Promise.all(this.markerWriteChains.values());
      await this.workerUpdateAcknowledgements;
    })();

    return await this.disposePromise;
  }

  async respondToPermissionRequest(
    runId: string,
    params: Readonly<{
      requestId: string;
      approved: boolean;
      response?: import('@/agent/permissions/BasePermissionHandler').PermissionResult;
      responseTarget?: ExecutionRunParentSessionPermissionResponseTarget | null;
    }>,
  ): Promise<ExecutionRunPermissionResponseBridgeResult> {
    const run = this.runs.get(runId) ?? null;
    if (!run) {
      return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
    }
    if (run.status !== 'running') {
      return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
    }

    const ctrl = this.controllers.get(runId) ?? null;
    if (!ctrl || ctrl.kind !== 'backend' || ctrl.cancelled) {
      return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
    }

    const target = params.responseTarget ?? null;
    if (
      !target
      || target.runId !== run.runId
      || target.sessionId !== run.sessionId
      || target.callId !== run.callId
      || target.sidechainId !== run.sidechainId
      || target.backendId !== run.backendId
      || !target.controllerOccurrenceId
      || target.controllerOccurrenceId !== ctrl.controllerOccurrenceId
    ) {
      return {
        ok: false,
        errorCode: 'execution_run_invalid_action_input',
        error: 'Permission response target does not match the active execution run',
      };
    }
    if (target.providerRequestId !== params.requestId) {
      return {
        ok: false,
        errorCode: 'execution_run_invalid_action_input',
        error: 'Permission response request id does not match the response target',
      };
    }

    const respondToPermission = ctrl.backend.permissionCapability === 'responds'
      ? ctrl.backend.respondToPermission
      : undefined;
    if (!respondToPermission) {
      return { ok: false, errorCode: 'execution_run_action_not_supported', error: 'Unsupported action' };
    }

    const delivery = await respondToPermission(params.requestId, params.approved, params.response);
    if (delivery.delivered !== true) {
      return {
        ok: false,
        errorCode: 'execution_run_permission_not_delivered',
        error: 'Permission response was not delivered',
        delivery,
      };
    }
    try {
      await this.readRunTranscriptPublisher(runId)(this.parentProvider, {
        type: 'permission-response',
        permissionId: params.requestId,
        approved: params.approved,
        decision: delivery.result?.decision ?? (params.approved ? 'approved' : 'denied'),
        sidechainId: run.sidechainId,
      });
    } catch {
      const custodyError = createExecutionRunTranscriptCustodyError();
      const finishedAtMs = this.getNowMs();
      cancelExecutionRunController(ctrl);
      try {
        await this.finishRun(
          runId,
          {
            status: 'failed',
            summary: custodyError.message,
            finishedAtMs,
            error: { code: custodyError.code, message: custodyError.message },
          },
          {
            output: {
              status: 'failed',
              summary: custodyError.message,
              runId: run.runId,
              callId: run.callId,
              sidechainId: run.sidechainId,
              backendTarget: run.backendTarget,
              intent: run.intent,
              startedAtMs: run.startedAtMs,
              finishedAtMs,
              error: { code: custodyError.code, message: custodyError.message },
            },
            isError: true,
          },
        );
      } catch {
        // finishRun claims terminal state before publishing the terminal fact.
        // A second transcript failure therefore remains the same typed custody
        // failure and must not keep the provider occurrence alive for replay.
      } finally {
        await settleExecutionRunController({
          runId,
          controller: ctrl,
          controllers: this.controllers,
        });
        this.emitPublicStateUpdated(runId);
      }
      return {
        ok: false,
        errorCode: 'execution_run_transcript_custody_unavailable',
        error: 'Permission response was delivered but its transcript fact was not admitted to durable custody',
        delivery,
      };
    }
    await this.writeActivityMarker(runId, this.getNowMs(), { force: true });
    this.emitPublicStateUpdated(runId, { alreadyRetained: true });
    return { ok: true, delivery };
  }

  async completePermissionRequest(
    runId: string,
    params: ExecutionRunPermissionCompletionInput,
    actor?: import('@happier-dev/protocol/sessions/permissions/v1').SessionPermissionAccountUserDecisionActorV1,
  ): Promise<Readonly<{ ok: true } | { ok: false; errorCode: string; error: string }>> {
    // The person's answer arrives through its own call; the request's stored form and its comparisons use this Run's scope.
    return await runInExecutionRunTranscriptSecretScope(this.readRunTranscriptSecrets(runId),
      () => this.completePermissionRequestInRunSecretScope(runId, params, actor));
  }

  private async completePermissionRequestInRunSecretScope(
    runId: string,
    params: ExecutionRunPermissionCompletionInput,
    actor?: import('@happier-dev/protocol/sessions/permissions/v1').SessionPermissionAccountUserDecisionActorV1,
  ): Promise<Readonly<{ ok: true } | { ok: false; errorCode: string; error: string }>> {
    const run = this.runs.get(runId) ?? null;
    if (!run || run.status !== 'running') {
      return { ok: false, errorCode: run ? 'execution_run_not_allowed' : 'execution_run_not_found', error: 'Not running' };
    }
    const controller = this.controllers.get(runId) ?? null;
    if (controller?.kind !== 'backend') {
      return { ok: false, errorCode: 'permission_request_not_found', error: 'Permission request not found' };
    }
    const interaction = controller.currentInputPermissionRequestStore ?? null;
    const store = interaction?.store ?? null;
    const outstanding = store?.readOutstandingRequest?.(params.requestId) ?? null;
    const target = readExecutionRunParentSessionPermissionResponseTarget(outstanding?.responseTarget);
    const ownsOccurrenceApproval = store === controller.standalonePermissionRequestStore && isOccurrenceApproval(outstanding);
    // A turn the Agent started by itself has no input; its question belongs to that report.
    const report = controller.detachedReport?.turn;
    const ownsReportRequest = report?.state === 'active'
      && (outstanding?.turnId === undefined ? !controller.turnInFlight : outstanding.turnId === report.turnId);
    if (
      !store?.completeRequest
      || !target
      || target.sessionId !== null
      || target.runId !== runId
      || target.callId !== run.callId
      || target.sidechainId !== run.sidechainId
      || target.backendId !== run.backendId
      || target.controllerOccurrenceId !== controller.controllerOccurrenceId
      || !this.isExactExecutionRunPermissionRequestIdentity(params.requestId, target)
      || (!ownsOccurrenceApproval && !ownsReportRequest && (!controller.turnInFlight || !interaction?.turnId
        || (controller.currentInputTurn && (interaction.turnId !== controller.currentInputTurn.turnId
          || !controller.currentInputTurn.inputIds.includes(interaction.localInputId)))))
    ) {
      return { ok: false, errorCode: 'permission_request_not_found', error: 'Permission request not found' };
    }
    const question = outstanding && isAgentStructuredQuestionRequest(outstanding) ? outstanding : null;
    const normalized = 'answers' in params && question && !question.nativeChoices
      ? normalizeStructuredQuestionPermissionAnswers({
          toolName: question.toolName, toolInput: question.toolInput, questionV1: question.questionV1,
          answers: params.answers, answerDetails: params.answerDetails,
        })
      : null;
    const answered = 'answers' in params
      ? question && !question.nativeChoices ? normalized : params
      : null;
    const answers = answered?.answers ?? null;
    const answerDetails = answered?.answerDetails;
    const questionCompletion = normalized?.completion;
    if (question && !question.nativeChoices
      && ('answers' in params || ('approved' in params && params.approved)) && !answers) {
      return { ok: false, errorCode: 'execution_run_invalid_question_answer', error: 'Invalid structured question answer' };
    }
    const response = 'nativeChoice' in params
      ? resolveNativePermissionChoice(outstanding?.nativeChoices, params.nativeChoice)?.result
      : 'answers' in params
        ? { decision: 'approved' as const, answers,
          ...(answerDetails === undefined ? {} : { answerDetails }) }
        : outstanding?.nativeChoices
          // As in a Session, a plain yes or no stands for the one choice the Agent offers for it.
          ? resolveNativePermissionChoice(outstanding.nativeChoices, resolvePlainNativePermissionChoice(outstanding.nativeChoices, params))?.result
        : { decision: params.approved ? 'approved' as const : 'denied' as const };
    if (!response) return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Invalid native permission choice' };
    const completed = await store.completeRequest({
      requestId: params.requestId,
      status: response.decision === 'abort' ? 'canceled' : response.decision === 'denied' ? 'denied' : 'approved',
      decision: response.decision,
      extraCompletedFields: { ...(questionCompletion?.secretAnsweredQuestionIds ? {} : response), ...(actor ? { permissionDecisionActorV1: actor } : {}) },
      ...(question ? { expectedQuestionOccurrence: question } : {}),
      ...(questionCompletion ?? (answers ? { structuredAnswersV1: answers,
        ...(answerDetails === undefined ? {} : { answerDetails }) } : {})),
      ...(questionCompletion?.secretAnsweredQuestionIds && answers ? {
        liveQuestionAnswer: { answers, ...(answerDetails === undefined ? {} : { answerDetails }) },
      } : {}),
    });
    this.emitPublicStateUpdated(runId);
    return completed
      ? { ok: true }
      : { ok: false, errorCode: 'permission_request_not_found', error: 'Permission request not found' };
  }

  private async promoteRun(runId: string): Promise<ExecutionRunActionResult> {
    const run = this.runs.get(runId);
    if (run && !run.promoted && resolveExecutionRunLifecycle(run, this.controllers.get(runId) ?? null).projection.state === 'unavailable') {
      return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Run is unavailable for new input' };
    }
    await this.enqueueMarkerWrite(runId, async () => {
      const run = this.runs.get(runId);
      if (!run || run.promoted) return;
      await this.sendAcp(this.parentProvider, buildExecutionRunTranscriptCall({ ...run, promoted: true }));
      // Finish can settle while the call enters custody. Whoever observes the
      // terminal state and promotion first owns the one result publication.
      const current = this.captureCheckpoint(runId)!;
      if (current.status !== 'running') {
        await this.sendAcp(this.parentProvider, buildRetainedExecutionRunTranscriptResult(current), {
          localId: current.terminalOccurrenceId ?? `${current.callId}:result`,
          ...(current.resumeHandle ? { meta: { happierExecutionRun: { resumeHandle: current.resumeHandle } } } : {}),
        });
      }
      // From here a concurrent finish owns the result and queues its retained
      // state behind this write. An active Run keeps the mark between turns.
      this.runs.set(runId, { ...this.runs.get(runId)!, promoted: true });
      await retainExecutionRunState({ ...current, promoted: true });
      this.emitPublicStateUpdated(runId, { alreadyRetained: true });
    });
    return { ok: true, result: { runId, promoted: true } };
  }

  private async handoverRunResult(run: ExecutionRunState, input: unknown, requestedBy: ExecutionRunRequestedBy): Promise<ExecutionRunActionResult> {
    const parsed = ExecutionRunHandoverInputSchema.safeParse(input);
    if (!parsed.success) return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Invalid Run handover' };
    const host = this.sessionInteractionHost;
    const accountId = this.runtimeAccountId;
    const sessionId = run.sessionId;
    if (!sessionId || !accountId || host?.session.sessionId !== sessionId || host.session.hasOwnerMetadataAuthority?.() === false
      || (requestedBy !== 'account_owner' && (typeof requestedBy === 'string' || requestedBy.fromAnotherPerson || requestedBy.requester?.accountId !== accountId))
      || !isInstalledAccountExecutionRun({ run, installedAccountId: accountId })) {
      return { ok: false, errorCode: 'run_access_denied', error: 'The Run must belong to this Account' };
    }
    const binding = host.session.getServerBinding?.();
    const sourceContent = host.session.getStoredContentEncryptionContext?.();
    const credentials = await host.readOwnerAccountCredentials?.();
    if (!binding || !sourceContent || !credentials || readAccountIdFromToken(credentials.token) !== accountId) {
      return { ok: false, errorCode: 'target_unavailable', error: 'The Run host cannot reach the owning Account' };
    }
    const { recipientSessionId, expectedRecipientSessionId } = parsed.data;
    let target: Awaited<ReturnType<typeof fetchSessionById>>;
    try {
      target = await runWithServerHttpBaseUrl(binding.serverUrl, () => fetchSessionById({
        token: credentials.token, sessionId: recipientSessionId, reason: 'session-control', accessProjectionVersion: 1,
        signal: this.reportPublicationShutdown.signal,
      }));
    } catch {
      return { ok: false, errorCode: 'target_unavailable', error: 'The Run host cannot reach the successor Session' };
    }
    if (!target || target.archivedAt != null || readSessionAccessProjectionRoleV1(target) !== 'owner') {
      return { ok: false, errorCode: 'run_access_denied', error: 'The successor must be an unarchived Session of this Account' };
    }
    if (sourceContent.mode === 'e2ee') {
      const successor = target;
      const { hasOwnBoundSessionResultKey, resolveSessionTransportContext } = await import('@/session/services/resolveSessionTransportContext');
      try {
        const accepted = await runWithServerHttpBaseUrl(binding.serverUrl, async () => {
          const resolved = await resolveSessionTransportContext({
            credentials, idOrPrefix: recipientSessionId, session: successor, exact: true, reason: 'session-control',
            usage: 'fresh-read', signal: this.reportPublicationShutdown.signal,
          });
          return resolved.ok && await hasOwnBoundSessionResultKey(credentials, resolved);
        });
        if (!accepted) {
          return { ok: false, errorCode: 'content_unavailable',
            details: { reason: WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1 },
            error: "This result is end-to-end encrypted. Choose one of your own end-to-end encrypted Sessions." };
        }
      } catch {
        return { ok: false, errorCode: 'target_unavailable', error: 'The Run host cannot reach the successor Session' };
      }
    }
    const result = await handoverRetainedExecutionRunResult({ runId: run.runId, sessionId, recipientSessionId, expectedRecipientSessionId,
      ownerAccountId: accountId,
      claimReturn: localId => {
        if (this.takenWorkerUpdateWakes.has(localId)) return undefined;
        this.takenWorkerUpdateWakes.add(localId);
        return () => { this.takenWorkerUpdateWakes.delete(localId); };
      },
      checkPreviousReturn: async previous => {
        const transport = host.session.getMachineAdmissionTransport?.();
        if (!transport) return 'unavailable';
        try {
          const source = { sourceSessionId: sessionId, runId: run.runId, terminalEventId: previous.terminalEventId };
          const localId = deriveStartedExecutionRunHandoverLocalIdV1(source);
          const result = await transport({ v: 1, operation: 'check_run_handover_return', sessionId: previous.sessionId, localId,
            startedWorkReturn: { kind: 'execution_run_handover', sessionId: previous.sessionId, localId, ...source },
          }, { signal: this.reportPublicationShutdown.signal });
          if (result.status === 'alreadyAccepted' && result.localId === localId) return 'accepted';
          return result.status === 'rejected' && result.code === 'session_input_run_handover_not_accepted' ? 'openable' : 'unavailable';
        } catch {
          return 'unavailable';
        }
      },
    });
    if (result.ok && run.status !== 'running') {
      void this.recoverWorkerUpdates().catch(() => logger.warn('[EXECUTION RUN] Could not retry the handed-over return', { runId: run.runId }));
    }
    return result;
  }

  async applyAction(
    runId: string,
    params: ExecutionRunActionParams,
    opts?: Readonly<{
      requestedBy?: ExecutionRunRequestedBy;
      causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
      effectiveCallerPermissionMode?: string;
      agentStartContext?: import('@happier-dev/protocol/account/settings/admitAgentStartV1').AgentStartContextV1;
      readNativeOfferedModel?: ExecutionRunManagerStartParams['readNativeOfferedModel'];
      reviewRoundCapture?: Parameters<ReviewRunCommentService['prepareNewRound']>[1];
      reviewRoundCustody?: import('./executionRunTypes').ExecutionRunReviewRoundCustody;
      /** The settings this Action was admitted with. A Run it starts takes them instead of opening the Account's again. */
      accountSettings?: ExecutionRunManagerStartParams['accountSettings'];
    } & Pick<ExecutionRunRuntimeCreateOptions, 'projectLaunchContext' | 'resolveAccountSettingsSnapshot'>>,
  ): Promise<ExecutionRunActionResult> {
    await this.recoverRetainedRun(runId);
    const accountSnapshotResolver = opts && Object.hasOwn(opts, 'resolveAccountSettingsSnapshot')
      ? opts.resolveAccountSettingsSnapshot
      : this.bindInvocationAccountSettingsSnapshot(opts?.projectLaunchContext?.ingress);
    const run = this.runs.get(runId) ?? null;
    const requester = resolveExecutionRunRequester(opts?.requestedBy ?? 'not_named', run?.launch?.actionRequestAttributionV1, this.runtimeAccountId);
    // Everything this Action starts or sends belongs to the person who asked for the Action.
    const requestedBy = requester ?? opts?.requestedBy ?? 'not_named';
    if (run && params.actionId === EXECUTION_RUN_HANDOVER_ACTION_ID_V1) {
      return await this.handoverRunResult(run, params.input, opts?.requestedBy ?? 'not_named');
    }
    if (!run && params.actionId !== 'review.triage') {
      return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
    }
    if (!run && params.actionId === 'review.triage') {
      return this.reviewComments ? await this.reviewComments.triage(runId, params.input)
        : { ok: false, errorCode: 'review_comment_persistence_unavailable', error: 'ReviewComment persistence is unavailable' };
    }
    if (run && params.actionId === 'approval_profile.set') {
      const parsed = ExecutionRunApprovalProfileSetInputSchema.safeParse(params.input);
      if (!parsed.success) return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Invalid approval profile selection' };
      this.runs.set(runId, { ...run, approvalProfileId: parsed.data.approvalProfileId,
        approvalProfileTeamOrGroupDerived: false });
      if (run.status === 'running') await this.writeActivityMarker(runId, this.getNowMs(), { force: true });
      else await this.enqueueMarkerWrite(runId, () => retainExecutionRunState(this.captureRetainedState(runId)!));
      this.emitPublicStateUpdated(runId, { alreadyRetained: true });
      return { ok: true, result: { approvalProfileId: parsed.data.approvalProfileId } };
    }
    // Going on with a Run never gives it more than it had, whatever the caller may do.
    const runMode = run && executionRunPermissionIntentV1(run.permissionMode);
    const callerMode = opts?.effectiveCallerPermissionMode;
    const held = runMode && callerMode ? resolveEffectivePermissionMode({ admittedPermissionCeiling: runMode, currentMode: callerMode }) : null;
    const narrowedPermissionMode = held?.ok && held.effectiveMode === runMode ? run!.permissionMode : callerMode;
    // Narration selects other Reviews. Follow-up preparation reads the effective findings.
    if (run?.intent === 'review' && (params.actionId === 'review.walkthrough'
      || params.actionId === 'review.explain_findings' || params.actionId === 'review.follow_up')) {
      await this.recoverRetainedRuns();
    }
    // The built-in Side Question promotes retained transcript metadata. Its next prompt owns executable acquisition.
    let resolution: Awaited<ReturnType<ExecutionRunHostBridge['resolveExecutionRunProfileCatalog']>> =
      run?.intent === 'side_question' && !run.profileId && params.actionId === SIDE_QUESTION_PROMOTE_ACTION_ID
        ? { profileCatalog: this.readRunProfileCatalog(runId) }
        : await this.resolveExecutionRunProfileCatalog(run?.backendTarget, runId);
    // A recovered occurrence has no retained native catalog. Reacquire through
    // the same snapshot owner for this action, then release it with the action.
    if (params.actionId === 'review.walkthrough' && this.resolveExecutionRunProfileCatalogOption
      && (!resolution.readNativeOfferedModel || run?.status !== 'running')) {
      await resolution.release?.();
      resolution = await this.resolveExecutionRunProfileCatalog(run?.backendTarget, undefined, false,
        run ? resolveExecutionRunResumeBackendOptions({ run }).runnerAgentTarget : undefined);
    }
    try {
      return await applyExecutionRunAction({
        runId,
        params,
        runs: this.runs,
        controllers: this.controllers,
        voiceAgentManager: this.voiceAgentManager,
        recoverRetainedRun: async id => { await this.recoverRetainedRun(id); },
        requestedBy,
        startRun: async (startParams) => {
          startParams = { ...startParams,
            ...(opts?.accountSettings ? { accountSettings: opts.accountSettings } : {}),
            ...(startParams.roleId ? { resolvedRole: opts?.agentStartContext?.roles[startParams.roleId] } : {}) };
          const newRound = params.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1;
          const startFresh = () => this.startWithRetainedRuntime({ ...startParams, agentAccountSettings: undefined, resumeHandle: null, requestedBy,
            ...(opts?.readNativeOfferedModel ? { readNativeOfferedModel: opts.readNativeOfferedModel } : {}),
            ...(opts?.projectLaunchContext ? { projectLaunchContext: opts.projectLaunchContext } : {}),
          }, undefined, { resolveAccountSettingsSnapshot: accountSnapshotResolver });
          const continuedRequester = readRequesterAccountActionContext(readRunRequesterAuthorization(opts?.projectLaunchContext?.ingress));
          const authorization = startParams.requesterExecutionAuthorization;
          const continued = authorization && readRestrictedReviewTurnBindingV1(authorization.binding);
          const retainedParent = continued && !this.controllers.has(runId) ? this.runs.get(runId) : undefined;
          // A separate press lends its own runner inputs and never resumes the former sign-in or Role.
          if (newRound && (continued || startParams.resumeHandle === null || continuedRequester?.reviewRoles
            || authorization && isPlainRestrictedReviewNewRoundBindingV1(authorization.binding))) return await startFresh();
          const parentId = runId;
          const previous = this.runs.get(parentId);
          // Establish the retained occurrence even for a finished reviewer. Its
          // controller is the one input authority while a child borrows the native conversation.
          const ensured = await this.ensure(parentId, { resume: true, inputFollowsResume: true,
            ...(continued ? { executionAuthorization: authorization } : {}),
            resolveAccountSettingsSnapshot: accountSnapshotResolver,
            ...(requester ? { actionRequestAttributionV1: requester } : {}),
            ...(opts?.projectLaunchContext ? { projectLaunchContext: opts.projectLaunchContext } : {}),
            ...(opts?.causalPermissionAuthority ? { causalPermissionAuthority: opts.causalPermissionAuthority } : {}) });
          if (!ensured.ok) {
            // Nothing was asked yet, so a new round reads the code with a fresh reviewer.
            if (newRound) return await startFresh();
            throw createExecutionRunCodedError(ensured.errorCode, ensured.error);
          }
          const endedParent = previous && previous.status !== 'running' ? previous : undefined;
          const controller = this.controllers.get(parentId);
          if (controller?.kind !== 'backend' || !controller.runtimeId) {
            throw createExecutionRunCodedError('execution_run_not_allowed', 'The retained reviewer is unavailable');
          }
          const runtimeId = controller.runtimeId;
          // A Pending dispatch can have effects before its acceptance event sets
          // turnInFlight. Join that existing custody before claiming the turn.
          await controller.pendingInputAcceptance;
          const parent = this.runs.get(parentId);
          if (!parent || parent.status !== 'running' || this.controllers.get(parentId) !== controller || controller.cancelled) {
            throw createExecutionRunCodedError('execution_run_not_allowed', 'The retained reviewer is unavailable');
          }
          if (controller.turnInFlight || controller.delegatedTurn) {
            throw createExecutionRunCodedError('execution_run_busy', 'The reviewer is processing another input');
          }
          let resolveAdmission!: (id: string | null) => void;
          let resolveSettlement!: () => void;
          const custody = {
            admission: new Promise<string | null>(resolve => { resolveAdmission = resolve; }),
            settled: new Promise<void>(resolve => { resolveSettlement = resolve; }),
          };
          controller.delegatedTurn = custody;
          controller.turnInFlight = true;
          this.runs.set(parentId, { ...parent, runClass: 'long_lived', ioMode: 'streaming' });
          this.emitPublicStateUpdated(parentId);
          const release = async () => {
            try {
              if (controller.delegatedTurn !== custody) return;
              controller.delegatedTurn = undefined;
              controller.turnInFlight = false;
              const processExit = controller.ownedProcessStop?.currentAttempt;
              if (endedParent && controller.cancelled && processExit
                && await processExit.then(() => true, () => false)
                && this.controllers.get(parentId) === controller) {
                // A verified stop of the loan ends the reopened occurrence,
                // preserving the lender's original result and resume identity.
                this.runs.set(parentId, endedParent);
                this.budgetRegistry?.releaseExecutionRun(parentId);
                await this.enqueueMarkerWrite(parentId, async () => {
                  await releaseRetainedExecutionRunHost(endedParent);
                  if (endedParent.finishedAtMs !== undefined) {
                    await writeExecutionRunMarker(projectExecutionRunTerminalMarker(
                      endedParent, endedParent.finishedAtMs, parent.launch?.connectedServicesRegistration,
                    ));
                  }
                }).finally(async () => {
                  await settleExecutionRunController({ runId: parentId, controller, controllers: this.controllers });
                  this.emitPublicStateUpdated(parentId, { alreadyRetained: true });
                });
              } else {
                this.emitPublicStateUpdated(parentId);
                if (retainedParent) await this.settleIdleResumableRun(parentId, 'finish');
              }
            } finally { resolveSettlement(); }
          };
          const observeSettlement = (childId: string) => {
            resolveAdmission(childId);
            void this.waitForTerminal(childId).then(release).catch(() => {
              // No terminal witness means the native turn still owns custody.
              logger.warn('[EXECUTION RUN] Follow-up settlement observation failed', { runId: parentId, childRunId: childId });
            });
          };
          const stopBorrowedTurn = async (inputMayBeActive: boolean) => {
            if (controller.delegatedTurn !== custody || this.controllers.get(parentId) !== controller) {
              throw createExecutionRunCodedError('execution_run_stop_unavailable', 'The retained reviewer is unavailable');
            }
            if (!endedParent) {
              if (!inputMayBeActive) return;
              await controller.backend.cancel(runtimeId);
              if (!await controller.backend.canContinueAfterCancellation?.(null)) {
                throw createExecutionRunCodedError('execution_run_stop_unavailable', 'The retained reviewer turn could not be verified as ended');
              }
              return;
            }

            // Reopening a finished Run to lend its conversation gave this turn
            // exclusive use of the native process. The lender still owns its exit.
            const exit = requestExecutionRunOwnedProcessStop({ runId: parentId, controller, controllers: this.controllers });
            if (!exit) throw createExecutionRunCodedError('execution_run_stop_unavailable', 'The retained reviewer has no process owner');
            cancelExecutionRunController(controller);
            await exit;
          };
          try {
            const { start: _start, ...selection } = resolveExecutionRunResumeBackendOptions({ run: parent });
            const started = await this.startWithRetainedRuntime({ ...startParams, ...selection, requestedBy,
              ...(opts?.projectLaunchContext ? { projectLaunchContext: opts.projectLaunchContext } : {}),
            }, { runId: parentId, controller, newRound, stopBorrowedTurn }, { resolveAccountSettingsSnapshot: accountSnapshotResolver });
            observeSettlement(started.runId);
            return started;
          } catch (error) {
            resolveAdmission(null);
            await release();
            throw error;
          }
        },
        ...(run && run.sessionId !== null
          ? { enqueueCommittedAcp: this.streamedTranscriptSession?.enqueueAgentMessageCommitted }
          : {}),
        parentProvider: this.parentProvider,
        profileCatalog: resolution.profileCatalog,
        ...(opts?.causalPermissionAuthority
          ? { causalPermissionAuthority: opts.causalPermissionAuthority }
          : {}),
        ...(narrowedPermissionMode ? { effectiveCallerPermissionMode: narrowedPermissionMode } : {}),
        ...(this.reviewComments ? { reviewComments: this.reviewComments } : {}),
        ...(opts?.reviewRoundCapture ? { reviewRoundCapture: opts.reviewRoundCapture } : {}),
        ...(opts?.reviewRoundCustody ? { reviewRoundCustody: opts.reviewRoundCustody } : {}),
        promoteRun: this.promoteRun.bind(this),
        applyReviewNarrationAction: async (actionId, input) => {
          const enqueue = this.sessionInteractionHost?.session.enqueueSessionUserMessageWithDisposition;
          if (run?.sessionId !== null && !enqueue) return { ok: false, errorCode: 'execution_run_host_action_unavailable', error: 'Canonical Session Pending admission is unavailable' };
          const host = {
            runId, input, cwd: this.cwd, runs: this.runs, controllers: this.controllers,
            nativeModelRegistry: resolution.nativeModelRegistry,
            acpCatalogSnapshot: (await accountSnapshotResolver?.())?.acpCatalog,
            startRun: (params: ExecutionRunManagerStartParams) => this.startWithRetainedRuntime({ ...params, requestedBy,
              ...(opts?.projectLaunchContext ? { projectLaunchContext: opts.projectLaunchContext } : {}),
              ...(opts?.causalPermissionAuthority ? { causalPermissionAuthority: opts.causalPermissionAuthority } : {}) },
              undefined, { resolveAccountSettingsSnapshot: accountSnapshotResolver }),
            ensureRun: (id: string) => this.ensure(id, { resume: true,
              resolveAccountSettingsSnapshot: accountSnapshotResolver,
              ...(opts?.projectLaunchContext ? { projectLaunchContext: opts.projectLaunchContext } : {}),
              ...(opts?.causalPermissionAuthority ? { causalPermissionAuthority: opts.causalPermissionAuthority } : {}) }),
            waitForTerminal: (id: string, signal: AbortSignal) => this.waitForTerminal(id, { signal }),
            enqueueInput: async ({ runId: id, text, localId }: Readonly<{ runId: string; text: string; localId: string }>): Promise<ReviewNarrationInputAdmission> => {
              const target = this.runs.get(id);
              // The owner's own request isn't limited. Anybody else's names its limits, or gets no more than the Run itself.
              const work = target && (opts?.causalPermissionAuthority || opts?.requestedBy !== 'account_owner')
                ? readExecutionRunWorkAuthority(target, opts?.causalPermissionAuthority) : undefined;
              if (target?.sessionId !== null) return enqueue!.call(this.sessionInteractionHost!.session,
                { text, localId, ...(requester || work ? { inputAdmission: buildTrustedHostSessionInputAdmissionV1(null, requester,
                  work?.admittedPermissionCeiling) } : {}),
                  recipient: { kind: 'execution_run' as const, runId: id }, requestedAction: { v: 1 as const, kind: 'enqueue' as const } });
              // Detached turns use the incumbent Run sender and its exact input custody.
              const sent = await this.takeTurn(id, { message: text, localInputId: localId, requestedBy,
                ...(opts?.causalPermissionAuthority ? { causalPermissionAuthority: opts.causalPermissionAuthority } : {}),
                ...(opts?.effectiveCallerPermissionMode !== undefined ? { effectiveCallerPermissionMode: opts.effectiveCallerPermissionMode } : {}) });
              if (sent.ok) return { status: 'accepted', localId };
              return { status: !sent.errorCode || isActionOutcomeUnknownErrorCodeV1(sent.errorCode) ? 'outcomeUnknown' : 'rejected',
                code: sent.errorCode ?? 'narration_input_admission_unknown', message: sent.error, failureCause: sent.failureCause };
            },
            onStateUpdated: (id: string) => this.emitPublicStateUpdated(id),
            failNarration: async (id: string, inputId: string | undefined, code: string, message: string) => {
              const controller = this.controllers.get(id);
              if (controller?.kind !== 'backend' || controller.cancelled) return;
              const publication = await this.resolveExecutionRunProfileCatalog(run?.backendTarget, id);
              try { await publishExecutionRunTurn({ runId: id, turnId: inputId ?? `review-narration-failed:${id}`, ...(inputId ? { inputIds: [inputId] } : {}),
                rawText: '', finishedAtMs: this.getNowMs(), diagnostic: { code, message }, controller,
                controllers: this.controllers, runs: this.runs, profileCatalog: publication.profileCatalog,
                sendAcp: this.readRunTranscriptPublisher(id), parentProvider: this.parentProvider,
                reviewComments: this.reviewComments,
                onPublicStateUpdated: (updatedId) => this.emitPublicStateUpdated(updatedId) });
              } finally { await publication.release?.(); }
            },
          };
          return actionId === 'review.walkthrough' ? await applyReviewWalkthroughAction(host) : await applyReviewExplainFindingsAction(host);
        },
        onVoiceAgentWelcomed: async (welcomedRunId, welcomedEpoch) => {
          if (this.runs.get(welcomedRunId)?.sessionId === null) return;
          const callback = this.onVoiceAgentWelcomed;
          if (!callback) return;
          const publicRun = this.getPublic(welcomedRunId);
          if (!publicRun) return;
          await callback(publicRun, welcomedEpoch);
        },
      });
    } finally {
      await resolution.release?.();
    }
  }
}
