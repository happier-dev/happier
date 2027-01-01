import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { MachinePoolCapacityWaitV1 } from '@happier-dev/protocol/machines/pools/v1';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { createDaemonAdmissionDrain, projectSessionSpawnAdmissionRefusal, waitForSessionSpawnAdmission } from '@/daemon/lifecycle/admissionDrain';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { projectDaemonSpawnUnavailable } from '@/session/shared/spawnSessionContract';
import { projectSessionSpawnNewRefusalFailureV1, type SessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SESSION_PREPARATION_FAILURE_PREVIEWS } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createStartingMachinePoolWorkers } from '@/daemon/lifecycle/startingMachinePoolWorkers';
import { readWorkflowRunEditedLeafV1, readWorkflowRunStepSettingsV1, workflowRunUpdateRequestDigestV1, type WorkflowRunEditedLeafV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { openWorkflowRunRevisionRecordV1, sealWorkflowRunRevisionStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import {
  accountId,
  agentTarget,
  authorization,
  authorizedConversations,
  configureNativeWorkflowAgent,
  createDirectRunKeyFixture,
  currentness,
  freshSessionCreationTags,
  freshSessionRecords,
  installedNativeWorkflowFixture,
  leafLabel,
  type LeafOutcome,
  machineId,
  readNativeLaunchBoundary,
  openRowProgress,
  projectDirectory,
  readSessionReadiness,
  retainedConversationDefaults,
  rowFor,
  sealDirectAccepted,
  sessionChanges,
  sessionId,
  sessionInputBoundary,
  sessionReadiness,
  step,
  unexpectedWorkflowDefinitions,
  workflowDaemonProcess,
  writeSessionReadiness,
} from './composedWorkflowHarness.composed.testkit';
import { WorkflowRunGetResultV1Schema, type WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunRevisionSubmissionV1Schema, workflowRunRevisionRecordIdV1, type WorkflowRunRevisionAdmittedSubmissionV1, type WorkflowRunRevisionRecordV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createBrowserDaemonRuntimeActionExecutor } from '@/daemon/browser/actions/runtimeActionExecutor';
import { createBrowserDaemonControlBroker } from '@/daemon/browser/control/broker';
import { createBrowserDaemonControlRoutes } from '@/daemon/browser/control/routes';
import { createBrowserDaemonFeatureGate } from '@/daemon/browser/featureGate';
import { createBrowserRequestRulesOwner } from '@/daemon/browser/sidecar/requestRulesOwner';
import { workflowBrowserSessionId } from './workflowBrowserPreparation';
import { writeReviewedHar } from '@/daemon/browser/diagnostics/saveHar';
import type { BrowserSidecarCdpEventNotification, BrowserSidecarContextCaptureSurface } from '@/daemon/browser/sidecar/controlAdapter';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, emptyConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createTestWorkflowCoordinator as createWorkflowCoordinator, unchangedExperimentMeasurement } from './workflowCoordinator.testkit';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fsPromises from 'node:fs/promises';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios, { AxiosError } from 'axios';
import { randomBytes, randomUUID } from 'node:crypto';
import { getAgentCliRuntimeSpec } from '@happier-dev/agents/cli/runtime';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1, WORKFLOW_RUN_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, WORKFLOW_RUN_SUMMARY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildComposerExpressionAttachmentV1, ComposerAttachmentInstanceIdV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { ActionsSettingsV1Schema, computeActionInputApprovalDigestV1, WorkflowDefinitionV1Schema, AutomationV3WorkerClaimResponseSchema, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE, getActionSpec, ActionIdSchema, AcpConfigOptionOverridesV1Schema, ConnectedServiceBindingsV2IngressSchema, WorkflowRunSummaryV1Schema, WorkflowActionOutputSchemasV1, sealWorkflowRunAcceptedEnvelopesV1, openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowCheckpointStoredEnvelopeV1, openWorkflowFinalResultStoredEnvelopeV1, openWorkflowProgressSnapshotV1, parseWorkflowStoredContentEnvelopeV1, resolveWorkflowRunDataKeyV1, WorkflowRunRecipientCensusResponseV1Schema, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, type WorkflowAcceptedAuthorizationV1, type WorkflowDefinitionV1, type WorkflowRunDataKeyV1, type WorkflowRunInvocationIndexV1, type WorkflowStep } from '@happier-dev/protocol';
import type { WaitForSessionInputReplyResult } from '@/session/services/sendSessionMessage';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readSessionInputRequest, settleSessionInputRequestV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { WorkflowRunExecutionSeedV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ApprovalProfileV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';
import { deriveMachineSetupCombinedRunIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { createMachineSetupEffectPlan } from '@happier-dev/cli-common/machineSetup';
import { createMachineUpdatesRolloutActionDeps } from '@/machines/setup/composeMachineUpdates';
import { createWorkflowApprovedOperationReader } from './workflowApprovedOperation';
import { bindProcessLogger, Logger } from '@/ui/logger';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { deriveExecutionRunIdFromActionRequestId } from '@/agent/runtime/bridges/executionRun/startExecutionRun';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import {
  WorkflowRunAddressedSummariesResultV1Schema, WorkflowRunStartRequestV1Schema, WorkflowRunSummariesRequestV1Schema,
  type WorkflowRunStartRequestV1,
} from '@happier-dev/protocol/workflows/actionsV1';
import { encodeWorkflowRunDefinitionRevisionV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { prepareWorkflowRunStartV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { buildWorkflowActionContext, createWorkflowAcceptedAuthorizationCurrentness } from './daemonRuntime';
import { createWorkflowActionContextResolver, createWorkflowActionReplayPolicyReader } from './workflowActionContext';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import { buildActionExecuteResultFromRecordedApprovalExecution } from '@happier-dev/protocol/actions/actionExecutor';
import { readWorkflowSessionStartAdmission } from './workflowSessionStartAdmission';
import { WorkflowSessionCompositionError } from './workflowConversation';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { createWorkflowRemoteSessionStartup } from './workflowRemoteSessionStartup';
import { projectRequesterHomeReadFailure } from '@/daemon/sessionEncryption/requesterCurrentness';
import { deliverExternalActionRequest } from '@/api/deliverExternalActionRequest';
import { createPrepareSessionSpawnTarget } from '@/session/creation/prepareSessionSpawnTarget';
import { createRpcCallError } from '@happier-dev/protocol/rpc/errors';
import { findCommittedWorkflowStartupSession } from './invocationRecoveryObserver';
import { deriveWorkflowSessionCreationTag } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionSpawnNewActionIdV1';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { resolveApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createMcpServerActionExecuteV1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import { createDaemonApprovalExecutionOriginCurrentness } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { type StoredCredentials } from '@/persistence';
import { projectWorkflowPermissionRequests } from '../../../../../apps/ui/sources/components/workflows/run/workflowPermissionRequests';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { decodeBase64, decryptLegacy, encodeBase64, encryptLegacy } from '@/api/encryption';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { ApiMachineClient } from '@/api/apiMachine';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineRequestV1Schema,
  SessionPendingEnqueueByMachineResponseV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { buildSessionTurnsProjectionV1, SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { TranscriptRow } from '@/api/session/fetchEncryptedTranscriptWindow';
import type { TranscriptMessageLookupResult } from '@/api/session/transcriptMessageLookup';
import type { SessionTurnV1 } from '@happier-dev/protocol';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { executeClaimedRun } from '@/daemon/automation/automationRunExecutor';
import { startAutomationWorker } from '@/daemon/automation/automationWorker';
import { startConnectedAutomationWorker } from '@/daemon/automation/automationWorker.testkit';
import { createAutomationClaimClient } from '@/daemon/automation/automationClaimClient';
import { createWorkflowRunCommittedNotificationHandler } from '@/notifications/activity/dispatchWorkflowRunUpdateNotification';
import { dispatchActionFromRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { createWorkflowActionExecutor } from '@/session/actions/workflowActionExecutor';
import { createWorkflowDefinitionActions as createCliWorkflowDefinitionActions } from '@/session/actions/workflowDefinitions';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { prepareWorkflowReplaySourceV1 } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { workflowInvocationKey, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, WorkflowRuntimeInterruption } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { createProductionDaemonWorkflowRuntime, createWorkflowInvocationRecoveryObserver } from './daemonRuntime';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { readHeldWorkflowStepInteraction } from './heldStepInteraction';
import { createWorkflowProducerBinding } from './workflowScopeBinding';
import { isWorkflowJsonObject, type WorkflowJsonValue } from './input';
import { observeForRunStart } from './missingAgentInstall';
import { buildWorkflowStepReportInstruction, createWorkflowSessionStepExecutor, type WorkflowSessionStartup } from './sessionStepExecutor';
import { runAdmittedObservedWorkflowSessionStartup as runObservedWorkflowSessionStartup } from './workflowSessionStartup.testkit';
import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { readExecutionRunWorkflowObservationSink, type ExecutionRunWorkflowObservationSink } from '@/agent/runtime/bridges/executionRun/executionRunWorkflowObservation';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createMachineSessionSpawnRpcHandler } from '@/session/actions/sessionLifecycleActions';
import { awaitTrackedRunnerAgentSessionOpen } from '@/daemon/agentRuntime/runnerAgentSessionOpenAttestation';
import { createWorkflowOriginContextInputPort } from '@/agent/runtime/session/contextOnly/workflowOriginInput';
import * as cliSpawn from '@/utils/spawnHappyCLI';
import { spawnRegularProcessAndWaitForWebhook } from '../spawn/spawnRegularProcessAndWaitForWebhook';
import { deliverSessionTargetLaunch, projectSessionTargetLaunchFailure, type SessionTargetAgentCatalog } from '../spawn/prepareSessionTargetPlacement';
import { waitForTerminalHostedSessionWebhook } from '../spawn/waitForTerminalHostedSessionWebhook';
import { TmuxUtilities } from '@/integrations/tmux/TmuxUtilities';
import { spawnWindowsHostedSessionAndWaitForWebhook } from '../spawn/spawnWindowsHostedSessionAndWaitForWebhook';
import { createExactWindowsProcessCancellation } from '../platform/windows/windowsProcessCustody';
import { hashProcessCommand } from '../sessionRegistry';
import { createSpawnLifecycleCallbacks } from '../spawn/createSpawnLifecycleCallbacks';
import { createOnChildExited } from '../sessions/onChildExited';
import type { TrackedSession } from '../types';
import type { SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { projectSpawnSessionControlErrorResponse, SpawnSessionControlErrorResponseSchema } from '@/session/shared/spawnSessionContract';
import { isPidPresent } from '@happier-dev/cli-common/process';
import { SessionLaunchRetiredV1Schema } from '@happier-dev/protocol/spawnSession';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { reloadConfiguration } from '@/configuration';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { resolveSpawnChildEnvironment } from '../spawn/resolveSpawnChildEnvironment';
import { buildSpawnChildProcessEnv } from '../spawn/buildSpawnChildProcessEnv';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';
import {
  createCoordinatorWorkspaceResolver,
  normalizeWorkflowProjectTarget,
  prepareWorkflowAcceptedWorkspaceTarget,
  resolveWorkflowWorkspace,
} from './resolveWorkflowWorkspace';
import { legacyPidSessionTrackingKey, trackedSessionsForProcess } from '@/daemon/sessions/sessionTrackingKey';
import { projectDiscussionModelParticipantLaunchV1 } from '@happier-dev/protocol/discussions/participants';
import { toWorkflowClaimForCoordination } from './worker';

const nativeLaunchBoundary = readNativeLaunchBoundary();

it.each(['starter', 'session-fallback', 'causal', 'agent', 'trigger', 'foreign'] as const)(
  'FIX247 binds the ordinary Workflow Action requester from accepted origin (%s)', async cause => {
    const runId = 'fix247-caller';
    const directory = await projectDirectory();
    const starter = { requestRef: 'fix247-start',
      requester: { serverId: 'home', accountId: cause === 'foreign' ? 'foreign-account' : accountId } };
    const causal = { requestRef: 'fix247-cause',
      requester: { serverId: 'home', accountId },
      persona: { serverId: 'home', sessionId }, origin: null };
    const hasStarter = cause === 'starter' || cause === 'session-fallback' || cause === 'causal' || cause === 'foreign';
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory,
      deliverResult: cause === 'session-fallback',
      ...(hasStarter ? { authenticatedStarterV1: starter } : {}),
      ...(cause === 'causal' ? { actionRequestAttributionV1: causal } : {}),
      definition: { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step(runId)] },
    });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    if (opened.kind !== 'available') throw new Error('fix247-accepted-snapshot-unavailable');
    const accepted = opened.content;
    expect(accepted.origin?.originSessionId).toBe(cause === 'session-fallback' ? sessionId : undefined);
    const context = { ...buildWorkflowActionContext({ ...accepted, runId }),
      serverId: 'home', runtimeAccountId: accountId };
    expect(context.authority).toBe('account_automation');
    expect(context.actionCaller).toMatchObject({ kind: 'workflowRun', runId,
      authorization: accepted.authorization });
    if (context.actionCaller?.kind !== 'workflowRun') throw new Error('fix247-caller-kind');
    expect(context.actionCaller.authenticatedStarterV1).toBe(cause === 'causal' ? undefined : accepted.origin?.authenticatedStarterV1);
    expect(Object.hasOwn(context.actionCaller, 'authenticatedStarterV1')).toBe(hasStarter && cause !== 'causal');
    expect(context.actionRequestAttributionV1).toEqual(cause === 'causal' ? causal : cause === 'session-fallback'
      ? { ...starter, persona: { serverId: starter.requester.serverId, sessionId }, origin: null } : undefined);
    // Exercise the real approval requester owner; authenticated execution/Run
    // ownership must never stand in for a missing or foreign starter.
    const admission = resolveApprovalRequesterConfirmationV1({
      context, actionId: 'discussion.post', input: {}, required: false,
    });
    expect(admission).toMatchObject(cause === 'starter' || cause === 'session-fallback' || cause === 'causal'
      ? { ok: true } : { ok: false, errorCode: 'approval_requester_unavailable' });
  },
);

/** Loses exactly one terminal parent settlement, leaving every durable row intact. */
function storageLosingFirstSettlement(kit: WorkflowRunStorageTestkit) {
  let pending = true;
  return {
    execute: async (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => {
      if (pending && String(operation.operation) === 'transition' && String(operation.state) !== 'running') {
        pending = false;
        throw new Error('simulated_daemon_loss_before_settlement');
      }
      return await kit.execute(operation, options);
    },
    settlementWasLost: () => !pending,
  };
}

function fanOutDefinition(failurePolicy: 'collect_outcomes' | 'fail_stop'): WorkflowDefinitionV1 {
  return {
    version: 1,
    inputs: [],
    defaults: retainedConversationDefaults(),
    blocks: [
      {
        kind: 'parallel',
        id: 'fan',
        failurePolicy,
        branches: [
          { id: 'healthy', blocks: [step('good')] },
          { id: 'broken', blocks: [step('bad'), step('must-not-run')] },
        ],
      },
      step('summary', {
        input: [{ kind: 'result', producer: { blockId: 'fan', scope: { kind: 'current' } }, path: [] }],
      }),
    ],
    finalOutput: { kind: 'result', producer: { blockId: 'summary', scope: { kind: 'current' } }, path: [] },
  };
}

it.each(['sequence', 'parallel', 'sequential items', 'parallel items', 'sequential fresh items'] as const)(
  'holds one person-stopped Workflow step in a %s until explicit Retry',
  async shape => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const from = (blockId: string) => ({ kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path: [] } as const);
    const items = shape === 'sequential items' || shape === 'sequential fresh items' || shape === 'parallel items';
    const fresh = shape === 'sequential fresh items';
    const held = step('held', { retry: { maxAttempts: 2, allowSideEffects: true },
      ...(fresh ? { execution: { conversation: { kind: 'fresh' } } } : {}) });
    if (fresh) {
      let launches = 0;
      sessionReadiness.start = () => ({ type: 'success', sessionId: `fresh-item-${++launches}`, sessionCreationOutcome: {
        disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
      } });
    }
    const blocks: WorkflowDefinitionV1['blocks'] = shape === 'sequence'
      ? [step('first'), { ...held, input: [from('first')] }, step('next', { input: [from('held')] })]
      : shape === 'parallel'
        ? [{ kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes',
          branches: [{ id: 'held-branch', blocks: [held] }, { id: 'healthy-branch', blocks: [step('healthy')] }] },
        step('next', { input: [from('group')] })]
        : [{ kind: 'loop', id: 'group', body: [held],
          repetition: { kind: 'items', items: { kind: 'literal', value: ['first', 'held', 'last'] },
            execution: shape === 'parallel items' ? 'parallel' : 'sequential',
            failurePolicy: 'collect_outcomes' } }, step('next', { input: [from('group')] })];
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    let access: 'view' | 'owner' = 'owner';
    const actionStorage = { ...storage, execute: async (operation: Parameters<typeof storage.execute>[0]) => {
      // A viewing Account can open the run's content. Only Home can authorize the write.
      if (operation.operation === 'invocations.recover' && access === 'view') {
        throw Object.assign(new Error('Forbidden'), { response: { status: 403, data: { error: 'run_access_denied' } } });
      }
      return storage.execute(operation);
    } };
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage: actionStorage, definitions: unexpectedWorkflowDefinitions(),
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      observeRecovery: async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }),
    });
    const claim = { runId, accountCurrentness: currentness, acceptedEnvelope };
    const boundary = sessionInputBoundary();
    const inputs = new Map<string, { label: string; destination: string }>();
    boundary.enqueue.mockImplementation(async request => {
      const localId = request.localInputId ?? randomUUID();
      inputs.set(localId, { label: leafLabel(request.text), destination: request.sessionId });
      return { status: 'accepted', localId };
    });
    let count = 0;
    boundary.observe.mockImplementation(async request => {
      await request.onInputMaterialized?.(Date.now());
      const accepted = inputs.get(request.localId);
      if (!accepted) throw new Error('Coordinator observed an input it had not admitted');
      const stopped = accepted.label === 'held' && ++count === (items ? 2 : 1);
      return { ok: true, sessionId: accepted.destination, localId: request.localId,
        result: stopped ? { kind: 'cancelled' }
          : { kind: 'final_text', text: request.localId },
        ...(stopped ? { replyOutcome: { kind: 'cancelled', stoppedByPerson: true } as const } : {}) };
    });
    const coordinate = (attempt: number) => workflowDaemonProcess({ directory, storage, sessionInput: boundary })({
      ...claim, attempt, expectedRevision: storage.run().revision,
    });
    await expect(coordinate(0)).resolves.toMatchObject({ state: 'interrupted', reason: 'stopped_by_person' });
    const findRows = (label: string) => storage.rows().map(({ index }) => index)
      .filter(index => openRowProgress(storage, index).invocationPath.blockId === label);
    const heldRows = findRows('held');
    const interrupted = heldRows.find(row => row.lifecycle === 'needs_attention');
    if (!interrupted) throw new Error('Coordinator did not hold the stopped input');
    expect(openRowProgress(storage, interrupted).reason?.code).toBe('stopped_by_person');
    const healthy = shape === 'sequence' ? findRows('first') : shape === 'parallel' ? findRows('healthy')
      : heldRows.filter(row => row.id !== interrupted.id);
    expect(healthy.map(row => row.lifecycle)).toEqual(shape === 'parallel items' ? ['completed', 'completed'] : ['completed']);
    expect(findRows('next')).toHaveLength(0);
    const admissions = [...inputs];
    expect(admissions).toHaveLength(shape === 'parallel items' ? 3 : 2);
    if (fresh) {
      expect(new Set(admissions.map(([, input]) => input.destination)).size).toBe(2);
      return;
    }
    const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: interrupted.id }, context,
    }));
    expect(details.invocation.recoveryAvailability?.reattach?.kind).not.toBe('available');
    const retry = details.invocation.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error('The stopped invocation must be retryable');
    const retryRequest = { actionId: 'workflow.run.invocations.retry', context, input: {
      runId, expectedRevision: storage.run().revision, invocation: { recordId: interrupted.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
    } } as const;
    if (shape === 'sequence') {
      access = 'view';
      await expect(owner.execute(retryRequest)).rejects.toMatchObject({ message: 'run_access_denied' });
      access = 'owner';
    }
    await expect(owner.execute(retryRequest)).resolves.toMatchObject({ disposition: 'accepted', run: { state: 'queued' } });
    await storage.execute({ operation: 'transition', runId, parentAttempt: 1,
      expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
    const resumed = await coordinate(1);
    expect(resumed).toMatchObject({ state: 'succeeded' });
    expect(resumed).not.toMatchObject({ completedWithFailures: true });
    const resumedInputs = [...inputs].slice(admissions.length).map(([, input]) => input);
    expect(resumedInputs.map(input => input.label))
      .toEqual(shape === 'sequential items' ? ['held', 'held', 'next'] : ['held', 'next']);
    expect(resumedInputs.every(input => input.destination === sessionId)).toBe(true);
    for (const prior of healthy) {
      expect(findRows(openRowProgress(storage, prior).invocationPath.blockId).find(row => row.id === prior.id)?.lifecycle)
        .toBe('completed');
    }
  },
);

it.each([
  ['review', true], ['review', false], ['wait', true], ['wait', false],
] as const)('presents the parallel %s with a person-stopped sibling (Stop branch first: %s)', async (kind, stopFirst) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const held = { id: 'held-branch', blocks: [step('held')] };
  const sibling = { id: 'sibling-branch', blocks: kind === 'review' ? [step('sibling', { pauseForReview: true })]
    : [{ kind: 'wait', id: 'sibling', document: { text: 'Continue', references: [], attachments: [] } } as const] };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes',
      branches: stopFirst ? [held, sibling] : [sibling, held] }] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const sessionInput = sessionInputBoundary({ sibling: { kind: 'final_text', text: 'Ready to review' } });
  const observe = sessionInput.observe.getMockImplementation()!;
  sessionInput.observe.mockImplementation(async request => {
    if (request.localId !== 'held') return observe(request);
    await request.onInputMaterialized?.(Date.now());
    return { ok: true, sessionId, localId: request.localId, result: { kind: 'cancelled' },
      replyOutcome: { kind: 'cancelled', stoppedByPerson: true } };
  });
  await expect(workflowDaemonProcess({ directory, storage, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope,
  })).resolves.toMatchObject({ state: 'waiting_for_review' });
  expect(rowFor(storage, 'held')).toMatchObject({ lifecycle: 'needs_attention' });
  expect(rowFor(storage, 'sibling')).toMatchObject({ lifecycle: 'waiting_for_review' });
});

it('holds a person-stopped cleanup step when the Workflow is running', async () => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('work')], alwaysAtEnd: [step('cleanup'), step('next-cleanup')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup: true });
  const sessionInput = sessionInputBoundary();
  const observe = sessionInput.observe.getMockImplementation()!;
  sessionInput.observe.mockImplementation(async request => {
    if (request.localId !== 'cleanup') return observe(request);
    await request.onInputMaterialized?.(Date.now());
    return { ok: true, sessionId, localId: request.localId, result: { kind: 'cancelled' },
      replyOutcome: { kind: 'cancelled', stoppedByPerson: true } };
  });
  await expect(workflowDaemonProcess({ directory, storage, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope,
  })).resolves.toMatchObject({ state: 'interrupted', reason: 'stopped_by_person' });
  expect(rowFor(storage, 'cleanup')).toMatchObject({ lifecycle: 'needs_attention' });
  expect(rowFor(storage, 'next-cleanup')).toBeUndefined();
});

it.each(['chat first', 'Workflow first', 'after the step holds'] as const)('ends the Workflow when both Stops arrive: %s', async order => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('held'), step('next')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage, definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    observeRecovery: async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }),
  });
  const observing = Promise.withResolvers<void>();
  const finishChatStop = Promise.withResolvers<void>();
  const allowObserverToSettle = Promise.withResolvers<void>();
  const chatStopped = Promise.withResolvers<void>();
  const sessionInput = sessionInputBoundary();
  sessionInput.observe.mockImplementation(async request => {
    await request.onInputMaterialized?.(Date.now());
    observing.resolve();
    await finishChatStop.promise;
    chatStopped.resolve();
    await allowObserverToSettle.promise;
    return { ok: true, sessionId, localId: request.localId, result: { kind: 'cancelled' },
      replyOutcome: { kind: 'cancelled', stoppedByPerson: true } };
  });
  const running = workflowDaemonProcess({ directory, storage, sessionInput })({
    runId, accountCurrentness: currentness, acceptedEnvelope, attempt: 0, expectedRevision: storage.run().revision,
  });
  try {
    await Promise.race([observing.promise, running.then(() => { throw new Error('Expected to observe the Session input'); })]);
    if (order !== 'Workflow first') {
      finishChatStop.resolve();
      await chatStopped.promise;
    }
    if (order === 'after the step holds') {
      allowObserverToSettle.resolve();
      await expect(running).resolves.toMatchObject({ state: 'interrupted', reason: 'stopped_by_person' });
    }
    await expect(owner.execute({ actionId: 'workflow.run.cancel', context, input: { runId,
      expectedRevision: storage.run().revision } })).resolves.toMatchObject({ intent: 'cancel_requested' });
  } finally {
    finishChatStop.resolve();
    allowObserverToSettle.resolve();
    await running;
  }
  if (order === 'after the step holds') {
    await createWorkflowRunRecoveryReader({ accountId, machineId,
      storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
        ? { candidates: [{ run: storage.run(), parentAttempt: 0 }] } : storage.execute(operation, options) },
      resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }),
      reconcileInvocation: createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId,
        observeSession: sessionInput.observe,
        actionExecutor: { execute: async () => { throw new Error('Stopped chat needs no further native action'); } } }),
    })('reconnect');
  }
  expect(storage.run().state).toBe('cancelled');
  const held = rowFor(storage, 'held')!;
  expect(held.lifecycle).toBe('cancelled');
  expect(rowFor(storage, 'next')).toBeUndefined();
  const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
    actionId: 'workflow.run.invocations.get', input: { runId, invocationId: held.id }, context,
  }));
  expect(details.invocation.recoveryAvailability?.retry?.kind).not.toBe('available');
});

it.each(['root', 'group'] as const)('runs Always once after Run Cancel reaches the real %s On Failure Session executor', async placement => {
  const channel = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => channel.close());
  const runId = 'c4545454-5454-4454-8454-545454545454';
  const directory = await projectDirectory();
  const work = step('work', { result: { kind: 'json', schema: { type: 'object' } } });
  const handlers = [step('failure'), step('failure-later')];
  const definition: WorkflowDefinitionV1 = placement === 'root'
    ? { version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [work], onRunFailure: handlers, alwaysAtEnd: [step('cleanup')] }
    : { version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [{ kind: 'group', id: 'group', body: [{ ...work, onFailure: { then: 'stop', steps: handlers } }], always: [step('cleanup')] }] };
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(await sealDirectAccepted({ runId, definition, directory })) });
  if (opened.kind !== 'available') throw new Error('Expected the admitted Workflow snapshot');
  const { acceptedEnvelope, hasCleanup } = sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain', accountId, runId,
    acceptedSnapshot: opened.content });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup });
  const transcripts: TranscriptMessageLookupResult[] = [];
  const turns: SessionTurnV1[] = [];
  const admissions: string[] = [];
  const discarded: string[] = [];
  let failureLocalId: string | undefined;
  let failureObserved = () => {};
  const observingFailure = new Promise<void>(resolve => { failureObserved = resolve; });
  let claimed = false;
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith('/v3/automations/worker/assignments')) return { data: { assignments: [],
      settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } } };
    if (parsed.pathname.endsWith('/v3/automations/worker/run-lifecycle')) return { data: { sources: [] } };
    if (parsed.pathname.endsWith(`/v1/sessions/${sessionId}/turns`)) return { status: 200,
      data: SessionTurnsProjectionV1Schema.parse(buildSessionTurnsProjectionV1({ sessionId, updatedAt: Date.now(), turns })) };
    if (parsed.pathname.endsWith('/reply')) return await readSessionReadiness(String(url));
    if (parsed.pathname.includes('/messages/by-local-id/')) {
      const localId = decodeURIComponent(parsed.pathname.split('/').at(-1)!);
      if (localId === failureLocalId) failureObserved();
      return { status: 200, data: { message: transcripts.find(row => row.localId === localId) ?? null } };
    }
    if (parsed.pathname.endsWith(`/v1/sessions/${sessionId}/messages`)) return { status: 200,
      data: { hasMore: false, messages: transcripts.filter(row => row.seq > Number(parsed.searchParams.get('afterSeq') ?? 0)) satisfies TranscriptRow[] } };
    if (parsed.pathname.endsWith(`/v2/sessions/${sessionId}/pending`)) return { status: 200,
      data: { pending: failureLocalId && !discarded.includes(failureLocalId)
        ? [{ localId: failureLocalId, status: 'queued', requestedAction: { v: 1, kind: 'send_now' } }] : [] } };
    return await readSessionReadiness(String(url));
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (String(url).endsWith('/discard')) {
      const localId = decodeURIComponent(new URL(String(url)).pathname.split('/').at(-2)!);
      expect(localId).toBe(failureLocalId);
      expect(body).toEqual({ reason: 'session_input_cancelled' });
      discarded.push(localId);
      return { status: 200, data: { ok: true } };
    }
    if (!String(url).endsWith('/v3/automations/runs/claim')) return await writeSessionReadiness(String(url), body);
    if (claimed) return { data: { run: null, automation: null, accountCurrentness: null } };
    claimed = true;
    return { data: AutomationV3WorkerClaimResponseSchema.parse({ run: { id: runId, automationId: null,
      attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision,
      recipeKind: 'workflow-v2', triggerRetired: false, origin: { kind: 'direct' }, triggerId: null,
      workflowAcceptedSnapshotEnvelope: acceptedEnvelope }, automation: null, accountCurrentness: currentness }) };
  });
  const machine = new ApiMachineClient('token', { id: machineId, encryptionMode: 'plain', metadata: null,
    metadataVersion: 0, daemonState: null, daemonStateVersion: 0, dataEncryptionKey: 'plain' });
  Reflect.set(machine, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
    if (event !== SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1) throw new Error(`Unexpected Machine event: ${event}`);
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse(payload);
    if (request.content.t !== 'plain') throw new Error('Expected plaintext Session input');
    const record = request.content.v;
    if (!record || typeof record !== 'object' || Array.isArray(record) || !('content' in record)
      || !record.content || typeof record.content !== 'object' || Array.isArray(record.content)
      || !('text' in record.content) || typeof record.content.text !== 'string') throw new Error('Expected text Session input');
    const blockId = record.content.text.split('\n')[0];
    admissions.push(blockId);
    if (blockId === 'failure') {
      // A real admitted Pending input remains unmaterialized until Run Cancel
      // reaches cancelSessionInput and the HTTP Pending owner retires it.
      failureLocalId = request.localId;
    } else {
      const now = Date.now();
      const seq = transcripts.length + 1;
      transcripts.push({ id: `message-${seq}`, seq, localId: request.localId, sidechainId: null,
        createdAt: now, updatedAt: now, content: request.content });
      transcripts.push({ id: `message-${seq + 1}`, seq: seq + 1, localId: null, sidechainId: null,
        createdAt: now + 1, updatedAt: now + 1, content: { t: 'plain', v: { role: 'agent', content: { type: 'output', data: {
          type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: blockId === 'work' ? 'invalid JSON' : 'cleaned' }], stop_reason: 'end_turn' },
        } } } } });
      turns.push({ turnId: `turn-${seq}`, status: 'completed', startedAt: now, updatedAt: now + 1, terminalAt: now + 1,
        transcriptAnchors: { startUserMessageSeq: seq, userMessageSeqs: [seq], finalAssistantMessageSeq: seq + 1, endSeqInclusive: seq + 1 } });
    }
    return SessionPendingEnqueueByMachineResponseV1Schema.parse({ v: 1, result: { status: 'accepted', localId: request.localId } });
  } }));
  const processOptions = { storage: kit, directory, readActualConversation: true,
    machineAdmissionTransport: (request: Parameters<ApiMachineClient['enqueueSessionPendingByMachine']>[0],
      options: Parameters<ApiMachineClient['enqueueSessionPendingByMachine']>[1]) => machine.enqueueSessionPendingByMachine(request, options) };
  const worker = startConnectedAutomationWorker(startAutomationWorker, { token: 'token', credentials: { token: 'token', encryption: null }, machineId,
    coordinateWorkflowRun: workflowDaemonProcess(processOptions) });
  try {
    await worker.refreshAssignments();
    worker.handleServerUpdate({ id: 'queued', seq: 1, createdAt: 1, body: {
      t: 'automation-run-updated', runId, automationId: null, state: 'queued', scheduledAt: 1,
      startedAt: null, finishedAt: null, updatedAt: 1, machineId: null, targetMachineId: machineId,
    } });
    await observingFailure;
    expect(openRowProgress(kit, rowFor(kit, 'work')!)).toMatchObject({ reason: { code: 'invalid_result_contract' } });
    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
      definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }) });
    const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
      definitions: unexpectedWorkflowDefinitions(), runs: owner });
    const cancelled = WorkflowActionOutputSchemasV1['workflow.run.cancel'].parse(await actions({ actionId: 'workflow.run.cancel',
      input: { runId, expectedRevision: kit.run().revision },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } }));
    if (cancelled.intent !== 'cancel_requested') throw new Error('Run Cancel did not request cancellation');
    // Deliver the persisted owner's intent across the genuine server-push boundary.
    worker.handleServerUpdate({ id: 'cancel', seq: 2, createdAt: 2, body: {
      t: 'automation-run-updated', runId, automationId: null, state: 'running', scheduledAt: 1,
      startedAt: 1, finishedAt: null, updatedAt: 2, machineId, targetMachineId: machineId,
      attempt: 1, workflowControl: cancelled.intent,
    } });
    await expect.poll(async () => (await worker.liveWorkProducer.read()).items.length).toBe(0);
    expect(kit.run(), JSON.stringify({ admissions, discarded,
      rows: kit.rows().map(row => openRowProgress(kit, row.index)) })).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
    expect(admissions).toEqual(['work', 'failure', 'cleanup']);
    expect(discarded).toEqual([failureLocalId]);
    expect(rowFor(kit, 'failure')).toMatchObject({ lifecycle: 'cancelled' });
    expect(openRowProgress(kit, rowFor(kit, 'failure')!)).toMatchObject({ reason: { code: 'session_input_pending_retired' } });
    expect(rowFor(kit, 'cleanup')).toMatchObject({ lifecycle: 'completed' });
    expect(rowFor(kit, 'failure-later')).toBeUndefined();
    await workflowDaemonProcess(processOptions)({ runId, attempt: 1, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope });
    expect(admissions).toEqual(['work', 'failure', 'cleanup']);
  } finally { worker.stop(); await machine.shutdown(); }
});

it.each([
  ['ordinary', 'plain', 'owner', 'known'],
  ['ordinary', 'plain', 'owner', 'extended'],
  ['ordinary', 'plain', 'owner', 'invalid'],
  ['ordinary', 'plain', 'guest', 'absent'],
  ['claim-lost-during-startup', 'plain', 'owner', 'absent'],
  ['restart-before-birth', 'plain', 'owner', 'absent'],
  ['restart-before-input', 'plain', 'owner', 'absent'],
  ['restart-after-input', 'plain', 'owner', 'absent'],
  ['restart-before-birth', 'e2ee', 'owner', 'absent'],
  ['restart-before-input', 'e2ee', 'owner', 'absent'],
  ['restart-after-input', 'e2ee', 'owner', 'extended'],
  ['restart-before-birth', 'plain', 'guest', 'absent'],
  ['restart-before-input', 'plain', 'guest', 'absent'],
  ['restart-after-input', 'plain', 'guest', 'absent'],
] as const)('delivers a three-step Test through Session spawn, Machine admission and exact-turn observation (%s, %s, %s, %s attribution)', async (mode, accountMode, requester, replyAttribution) => {
  const channel = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => channel.close());
  const runId = '44444444-4444-4444-8444-444444444444';
  const childId = 'c444444444444444444444444';
  const directory = await projectDirectory();
  const { encryption, accountSecret, prepare } = await createDirectRunKeyFixture(accountMode);
  const guest = requester === 'guest';
  const authoredQuiet = guest && mode === 'ordinary';
  const requesterId = guest ? 'guest-account' : accountId;
  if (authoredQuiet) {
    freshSessionRecords.set(sessionId, createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', machineId, workDepth: 0,
      metadata: JSON.stringify({ machineId, path: directory, permissionMode: 'safe-yolo',
        claudeSessionId: 'native-lead', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }),
    }));
  }
  const machineAdmission = guest ? { actorAccountId: requesterId, custodianAccountId: accountId, machineId,
    installationId: 'fixture-installation', role: 'use' as const, encryptionMode: 'plain' as const } : undefined;
  const credentials: StoredCredentials = { token: guest ? 'guest-token' : 'token',
    encryption: accountMode === 'e2ee' ? { type: 'legacy', secret: accountSecret } : null };
  const { runCrypto, keyCensus } = await prepare(runId, 3);
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget,
    ...(authoredQuiet ? { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } } : {}),
    connectedServices: {
    v: 2, bindingsByServiceId: { 'happier.agent.claude/claude-subscription': { source: 'native' },
      'happier.agent.claude/anthropic': { source: 'native' } },
  } }, blocks: [
    step('first', { document: { text: 'FX44_FIRST', references: [], attachments: [] },
      ...(authoredQuiet ? { execution: { settings: { coordinationHelperQuietReport: { afterMinutes: null } } } } : {}) }),
    step('producer', { document: { text: 'FX44_PRODUCE', references: [], attachments: [] },
      result: { kind: 'json', schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false } } }),
    step('consumer', { document: { text: 'FX44_CONSUME', references: [], attachments: [] },
      input: [{ kind: 'result', producer: { blockId: 'producer', scope: { kind: 'current' } }, path: ['name'] }] }),
  ] };
  const definitionId = '44444444-5555-4444-8444-444444444444';
  let artifact: Record<string, unknown> = {};
  const transcripts: TranscriptMessageLookupResult[] = [];
  const turns: SessionTurnV1[] = [];
  const prompts: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    const parsed = new URL(String(url));
    if (guest && (parsed.pathname.includes(`/sessions/${childId}`) || authoredQuiet && parsed.pathname.includes(`/sessions/${sessionId}`))) {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
    }
    if (parsed.pathname.endsWith(`/v1/artifacts/${definitionId}/access/recipients`)) return { status: 200, data: {
      artifactId: definitionId, ownerAccountId: requesterId, access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } };
    if (parsed.pathname.endsWith(`/v1/artifacts/${definitionId}`)) return { status: 200, data: artifact };
    if (authoredQuiet && parsed.pathname === '/v1/account/entity-rows/prompt-library') {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
      return { status: 200, data: { status: 'listed', rows: [] } };
    }
    if (authoredQuiet && parsed.pathname === '/v1/account/profile') {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
      return { status: 200, data: { id: requesterId } };
    }
    if (authoredQuiet && parsed.pathname === '/v1/account/encryption') {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    }
    if (authoredQuiet && parsed.pathname.endsWith('/v1/artifacts') && parsed.searchParams.get('kinds') === '["role.v1"]') {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
      return { status: 200, data: { items: [], hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } } };
    }
    if (parsed.pathname.endsWith(`/v1/sessions/${childId}/turns`)) return { status: 200,
      data: SessionTurnsProjectionV1Schema.parse(buildSessionTurnsProjectionV1({ sessionId: childId, updatedAt: Date.now(), turns })) };
    if (parsed.pathname.endsWith('/reply')) {
      const localId = decodeURIComponent(parsed.pathname.split('/').at(-2)!);
      const input = transcripts.find(row => row.localId === localId);
      const turn = turns.find(row => row.transcriptAnchors?.startUserMessageSeq === input?.seq);
      const answer = transcripts.find(row => row.seq === turn?.transcriptAnchors?.finalAssistantMessageSeq);
      if (replyAttribution === 'absent' || !answer || !turn) return await readSessionReadiness(String(url));
      const extension = replyAttribution === 'extended' ? { futureField: true } : {};
      const reply = { v: 1, status: 'available', progress: {
        v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: turn.turnId,
        outcome: { kind: 'answer', result: { sessionId: childId, messageId: answer.id } },
        actionRequestAttributionV1: {
          requestRef: localId, origin: null, ...extension,
          requester: { serverId: 'server-1', accountId: replyAttribution === 'invalid' ? null : requesterId, ...extension },
          persona: { serverId: 'server-1', sessionId: childId, ...extension },
        },
      } };
      return { status: 200, data: parsed.searchParams.has('wait') ? { v: 1, settled: 'reply', reply } : reply };
    }
    if (parsed.pathname.includes('/messages/by-local-id/')) return { status: 200, data: { message:
      transcripts.find(row => row.localId === decodeURIComponent(parsed.pathname.split('/').at(-1)!)) } };
    if (parsed.pathname.endsWith(`/v1/sessions/${childId}/messages`)) {
      const messageId = parsed.searchParams.get('messageId');
      const messages = messageId === null
        ? transcripts.filter(row => row.seq > Number(parsed.searchParams.get('afterSeq') ?? 0))
        : transcripts.filter(row => row.id === messageId);
      return { status: 200, data: { hasMore: false, messages: messages satisfies TranscriptRow[] } };
    }
    return await readSessionReadiness(String(url));
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    if (guest && String(url).endsWith('/v2/sessions/lookup-by-tags')) {
      expect(options?.headers?.Authorization).toBe('Bearer guest-token');
    }
    if (!String(url).endsWith('/v1/artifacts')) return await writeSessionReadiness(String(url), body);
    if (!body || typeof body !== 'object') throw new Error('Invalid Artifact HTTP write');
    artifact = { ...body, id: definitionId, ownerAccountId: requesterId, access: 'owner', encryptionMode: 'plain',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, bodyWrittenBy: requesterId };
    return { status: 200, data: artifact };
  });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId: requesterId,
    origin: { kind: 'direct', ...(authoredQuiet ? { originSessionId: sessionId } : {}) },
    ...(accountMode === 'e2ee' ? { acceptedEnvelope: await sealDirectAccepted({ runId, directory, definition, runCrypto }), keyCensus } : {}) });
  if (accountMode === 'plain') {
    const artifactStore = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
    await artifactStore.create({ artifactId: definitionId, header: { kind: 'workflow-definition.v1', definitionId,
      revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'QA44 Session Test' } },
      savedBy: { kind: 'person', accountId: requesterId }, body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) });

    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => requesterId, storage: kit,
      definitions: createCliWorkflowDefinitionActions({ artifactStore }),
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    });
    const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
      definitions: createCliWorkflowDefinitionActions({ artifactStore }), runs: owner });
    const admitted = await actions({ actionId: 'workflow.run.start', input: { runId,
      source: { kind: 'saved', definitionId, revision: { headerVersion: 1, bodyVersion: 1 } } },
      context: { surface: 'rpc', authority: 'account_automation', callerPermissionMode: 'safe-yolo',
        ...(authoredQuiet ? { defaultSessionId: sessionId } : {}),
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'safe-yolo' },
        externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } });
    expect(admitted).toMatchObject({ admission: 'created' });
  }
  let launches = 0;
  const workerLifetime = new AbortController();
  const scope = { accountId: requesterId, machineId };
  const createOperations = () => createHostActionOperationRuntime({ machineId, resolveAccountId: async () => requesterId,
    generateOperationId: () => 'retained-startup' });
  let operations = createOperations();
  let interrupted = false;
  const spawnHandler = createMachineSessionSpawnRpcHandler({ handlers: {
    stopSession: async () => { throw new Error('Successful startup must not retire its runner'); },
    spawnSession: async options => {
    launches++;
    if (mode === 'restart-before-birth') throw new Error('Simulated daemon exit before Session commit');
    const metadata = buildCommittedLaunchMetadata({ options, directory, accountSettings: {} });
    if (authoredQuiet) expect(metadata).toMatchObject({
      lastNotifiedManagerSessionId: sessionId, tellLeadWhenQuietAfterMs: null,
      work: { sessionStartSettingsV1: {
        coordinationHelperQuietReport: { value: { afterMinutes: null }, source: 'step' },
      } },
    });
    const sessionMetadata = { ...metadata, machineId, permissionMode: 'default',
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } };
    freshSessionRecords.set(childId, createSessionRecordFixture({ id: childId, active: true, encryptionMode: accountMode, machineId,
      metadata: accountMode === 'e2ee' ? encodeBase64(encryptLegacy(sessionMetadata, accountSecret)) : JSON.stringify(sessionMetadata),
      origin: { kind: 'run_step', runId }, workDepth: 1 }));
    const tag = metadata.sessionCreationCorrespondenceV1?.sessionCreationTag;
    if (tag) freshSessionCreationTags.set(tag, childId);
    return { type: 'success', sessionId: childId, sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
  } }, awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), ...input, getTrackedSessions: () => [{
    trackingKey: legacyPidSessionTrackingKey(101), pid: 101, startedBy: 'daemon', happySessionId: childId,
    agentRuntimeDaemonServiceAuthorityFilePath: '/private/authority.json',
    agentRuntimeDaemonServiceSessionOpenAttestation: {
      request: { kind: 'create', sessionId: childId, cwd: directory }, providerSessionId: 'native',
    },
  }] }) });
  sessionReadiness.start = async raw => await spawnHandler(raw);
  const sessionStartup: WorkflowSessionStartup = input => runObservedWorkflowSessionStartup({ ...input,
    onObservation: async operation => {
      await input.onObservation?.(operation);
      if (mode !== 'ordinary' && mode !== 'restart-after-input' && !interrupted) {
        interrupted = true;
        // The real executor forwards worker/lease loss with this same bare abort.
        // Losing observation after the durable startup fact cannot abort its owner.
        workerLifetime.abort();
      }
    },
  }, { serverId: 'server-1', machineId, observeExecution: operations.observeExecution, rpcContext: {},
    transport: operation => ({ spawn: (request, options) => spawnHandler(request, { ...options, localActionContext: operation }),
      resolveSpawnSessionByNonce: async () => { throw new Error('No replacement startup'); } }),
    observeOperation: (target, options) => operations.handlers.getV2({ operationId: target.operationId,
      ...(options.waitForTerminal ? { waitForTerminal: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
    cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure: async () => {},
  });
  const machine = new ApiMachineClient(credentials.token, { id: machineId, encryptionMode: 'plain', metadata: null,
    metadataVersion: 0, daemonState: null, daemonStateVersion: 0, dataEncryptionKey: 'plain' });
  const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
    if (event !== SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1) throw new Error(`Unexpected Machine event: ${event}`);
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse(payload);
    expect(request.targetMachineId).toBe(machineId);
    expect(request.sessionId).toBe(childId);
    expect(request.content.t).toBe(accountMode === 'e2ee' ? 'encrypted' : 'plain');
    const record: unknown = request.content.t === 'plain' ? request.content.v
      : decryptLegacy(decodeBase64(request.content.c), accountSecret);
    expect(record).toMatchObject({ meta: { happierInputRequestV1: { v: 2, producer: 'workflow',
      caller: { kind: 'host' }, workflow: { purpose: 'invocation', runId } },
      happierProvenanceV1: { v: 2, kind: 'workflow_invocation', runId } } });
    if (!record || typeof record !== 'object' || Array.isArray(record) || !('content' in record)
      || !record.content || typeof record.content !== 'object' || Array.isArray(record.content)
      || !('text' in record.content) || typeof record.content.text !== 'string') throw new Error('Missing provider input');
    const text = record.content.text;
    prompts.push(text);
    const reply = text.startsWith('FX44_PRODUCE') ? '{"name":"FX44_NAMED_VALUE"}'
      : text.startsWith('FX44_CONSUME') ? text.includes('FX44_NAMED_VALUE') ? 'FX44_CONSUMED' : 'FX44_MISSING_VALUE' : 'FX44_STARTED';
    const now = Date.now();
    const seq = transcripts.length + 1;
    transcripts.push({ id: `message-${seq}`, seq, localId: request.localId, sidechainId: null, createdAt: now, updatedAt: now, content: request.content });
    const replyContent = { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: {
      role: 'assistant', content: [{ type: 'text', text: reply }], stop_reason: 'end_turn' } } } };
    transcripts.push({ id: `message-${seq + 1}`, seq: seq + 1, localId: null, sidechainId: null, createdAt: now + 1, updatedAt: now + 1,
      content: accountMode === 'e2ee' ? { t: 'encrypted', c: encodeBase64(encryptLegacy(replyContent, accountSecret)) }
        : { t: 'plain', v: replyContent } });
    if (mode === 'restart-after-input' && prompts.length === 1) workerLifetime.abort();
    turns.push({ turnId: `turn-${seq}`, status: 'completed', startedAt: now, updatedAt: now + 1, terminalAt: now + 1,
      transcriptAnchors: { startUserMessageSeq: seq, userMessageSeqs: [seq], finalAssistantMessageSeq: seq + 1, endSeqInclusive: seq + 1 } });
    return SessionPendingEnqueueByMachineResponseV1Schema.parse({ v: 1, result: { status: 'accepted', localId: request.localId } });
  } });
  // Install only the Socket.IO network boundary. ApiMachine admission, the
  // Session sender, exact-input observer and all Workflow owners remain real.
  Reflect.set(machine, 'socket', socket);
  try {
    const createProcess = () => workflowDaemonProcess({ storage: kit, directory, accountId: requesterId, credentials, encryption, readActualConversation: true, sessionStartup,
      machineAdmissionTransport: (request, options) => machine.enqueueSessionPendingByMachine(request, options) });
    if (mode !== 'ordinary') {
      await executeClaimedRun({ machineId, heartbeatMs: 5_000, leaseDurationMs: 30_000, signal: workerLifetime.signal,
        claimClient: createAutomationClaimClient({ token: credentials.token, createPublisherHeader: async () => null }),
        coordinateWorkflowRun: createProcess(),
        claimed: { protocol: 'v3', automation: null, accountCurrentness: encryption.witness,
          run: { id: runId, automationId: null, attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision,
            origin: { kind: 'direct' }, triggerId: null, machineAdmission, workflowAcceptedSnapshotEnvelope: kit.acceptedEnvelope()! } } });
      expect(await operations.handlers.getV2({ operationId: 'retained-startup', waitForTerminal: true }))
        .toMatchObject({ kind: 'found', operation: mode === 'restart-before-birth'
          ? { state: 'failed' } : { state: 'succeeded', result: { sessionId: childId } } });
      expect(prompts).toEqual(mode === 'restart-after-input'
        ? [`FX44_FIRST\n\n${buildWorkflowStepReportInstruction(childId)}`] : []);
      const retained = openRowProgress(kit, rowFor(kit, 'first', runCrypto)!, runCrypto);
      if (mode === 'restart-after-input') {
        expect(retained.execution).toMatchObject({ kind: 'session', sessionId: childId, localInputId: transcripts[0]?.localId });
      } else {
        expect(retained.execution).toMatchObject({ kind: 'action',
          awaitedOperations: [{ serverId: 'server-1', machineId, operationId: 'retained-startup' }],
          output: { operation: { scope, state: expect.stringMatching(/^(accepted|running)$/) } } });
      }
      if (mode !== 'claim-lost-during-startup') {
        operations = createOperations();
        expect(await operations.handlers.getV2({ operationId: 'retained-startup' })).toMatchObject({ kind: 'not_found' });
      }
    }
    const result = await createProcess()({ runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: encryption.witness, machineAdmission, acceptedEnvelope: kit.acceptedEnvelope()! });
    if (mode === 'restart-before-birth') {
      expect(result).toMatchObject({ state: 'failed' });
      expect(openRowProgress(kit, rowFor(kit, 'first', runCrypto)!, runCrypto)).toMatchObject({ reason: { code: 'workflow_startup_owner_absent' } });
      expect(launches).toBe(1);
      expect(prompts).toEqual([]);
      return;
    }
    if (replyAttribution === 'invalid') {
      expect(result).toMatchObject({ state: 'interrupted', reason: 'result_read_failed' });
      expect(kit.run()).toMatchObject({ state: 'interrupted' });
      expect(openRowProgress(kit, rowFor(kit, 'first', runCrypto)!, runCrypto))
        .toMatchObject({ reason: { code: 'result_read_failed' } });
      expect(prompts).toHaveLength(1);
      return;
    }
    expect(result, JSON.stringify(kit.rows().map(row => openRowProgress(kit, row.index, runCrypto)))).toMatchObject({ state: 'succeeded' });
    expect(launches).toBe(1);
    expect(prompts.map(text => text.split('\n')[0])).toEqual(['FX44_FIRST', 'FX44_PRODUCE', 'FX44_CONSUME']);
    expect(prompts[2]).toContain('FX44_NAMED_VALUE');
    if (authoredQuiet) {
      const reopened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...runCrypto,
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: requesterId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(kit.acceptedEnvelope()!) });
      if (reopened.kind !== 'available') throw new Error(reopened.kind);
      expect(reopened.content.materializedLeaves).toEqual(expect.arrayContaining([
        expect.objectContaining({ blockId: 'first', selection: expect.objectContaining({
          helperQuietReport: { value: { afterMinutes: null }, source: 'step', lock: null, groupConflict: false },
        }) }),
        expect.objectContaining({ blockId: 'producer', selection: expect.objectContaining({
          helperQuietReport: { value: { afterMinutes: 5 }, source: 'workflow', lock: null, groupConflict: false },
        }) }),
      ]));
    }
    expect(openRowProgress(kit, rowFor(kit, 'first', runCrypto)!, runCrypto).result).toBe('FX44_STARTED');
    expect(openRowProgress(kit, rowFor(kit, 'producer', runCrypto)!, runCrypto).result).toEqual({ name: 'FX44_NAMED_VALUE' });
    expect(openRowProgress(kit, rowFor(kit, 'consumer', runCrypto)!, runCrypto).result).toBe('FX44_CONSUMED');
  } finally { await machine.shutdown(); }
}, 30_000);

it.each(['never-sent', 'materialized'] as const)('goes on with a reclaimed admission and sends its input at most once (%s)', async evidence => {
  const channel = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => channel.close());
  const directory = await projectDirectory();
  const runId = '59595959-5959-4595-8595-595959595959';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('first')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  let lost = false;
  const sentInputIds: string[] = [];
  const coordinate = workflowDaemonProcess({ directory, readActualConversation: true, storage: {
    execute: async (operation, options) => {
      const response = await kit.execute(operation, options);
      if (!lost && operation.operation === 'invocations.fact' && operation.lifecycle === 'admitting') {
        lost = true;
        // The persisted admission is not proof that the following send ran.
        throw new WorkflowRuntimeInterruption();
      }
      return response;
    },
  }, machineAdmissionTransport: async request => {
    sentInputIds.push(request.localId);
    return { status: 'accepted', localId: request.localId };
  } });
  await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope }))
    .rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
  expect(rowFor(kit, 'first')?.lifecycle).toBe('admitting');
  expect(openRowProgress(kit, rowFor(kit, 'first')!)).not.toHaveProperty('execution');
  const controller = new AbortController();
  let interruptWait: ReturnType<typeof setImmediate> | undefined;
  // A newly sent input is answered at its first read, a reclaimed one while its turn still runs.
  let inputReads = evidence === 'never-sent' ? 1 : 0;
  let observedInputId = '';
  const inputMessage = () => ({ id: 'observed-workflow-input', seq: 1, localId: observedInputId,
    createdAt: 1, updatedAt: 1, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'first' } } } });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (new URL(String(url)).pathname.endsWith('/reply')) return await readSessionReadiness(String(url));
    if (String(url).includes('/messages/by-local-id/')) {
      if (evidence === 'materialized' || sentInputIds.length > 0) {
        inputReads++;
        observedInputId = decodeURIComponent(String(url).split('/').at(-1)!);
        return { status: 200, data: { message: inputMessage() } };
      }
      throw Object.assign(new Error('Message not found'), { isAxiosError: true,
        response: { status: 404, data: { error: 'Message not found' } } });
    }
    if (String(url).endsWith('/turns')) return { status: 200, data: buildSessionTurnsProjectionV1({ sessionId, updatedAt: 2,
      turns: [{ turnId: 'observed-workflow-turn', status: inputReads === 1 ? 'in_progress' : 'completed', startedAt: 1, updatedAt: 2,
        ...(inputReads === 1 ? {} : { terminalAt: 2 }),
        transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1,
          ...(inputReads === 1 ? {} : { finalAssistantMessageSeq: 2, endSeqInclusive: 2 }) } }] }) };
    if (String(url).includes('/messages?')) return { status: 200, data: { hasMore: false, messages: [inputMessage(),
      ...(inputReads === 1 ? [] : [{ id: 'observed-workflow-result', seq: 2, localId: null, createdAt: 2, updatedAt: 2,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'original input completed' } } } }])]
      .filter(row => row.seq > Number(new URL(String(url)).searchParams.get('afterSeq') ?? 0)) } };
    if (String(url).includes('/pending')) {
      // End an incorrect unbounded observer at its first event wait, allowing
      // RED to assert the missing visible result without a test timeout. Each
      // observation reads this list once before it looks for its input.
      if (inputReads > 1) interruptWait = setImmediate(() => controller.abort());
      return { status: 200, data: { pending: [] } };
    }
    return await readSessionReadiness(String(url));
  });
  try {
    const result = coordinate({ runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope, signal: controller.signal });
    await expect(result).resolves.toMatchObject({ state: 'succeeded' });
    expect(rowFor(kit, 'first')).toMatchObject({ lifecycle: 'completed', attempt: '0' });
    expect(openRowProgress(kit, rowFor(kit, 'first')!)).toMatchObject({ result: 'original input completed' });
    const inputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: rowFor(kit, 'first')!.id });
    expect(observedInputId).toBe(inputId);
    expect(sentInputIds).toEqual(evidence === 'never-sent' ? [inputId] : []);
  } finally { if (interruptWait) clearImmediate(interruptWait); controller.abort(); }
});

it('waits for an input Home still holds while its Session comes back after the computer stopped', async () => {
  const directory = await projectDirectory();
  const runId = '59595959-5959-4595-8595-595959595961';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('first')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  // Home took the input and the computer stopped before it could note that.
  const held: string[] = [];
  const input = sessionInputBoundary();
  const observe = input.observe.getMockImplementation()!;
  input.enqueue.mockImplementationOnce(async request => {
    held.push(deriveWorkflowSessionInputLocalIdV2(request.workflow!));
    throw new WorkflowRuntimeInterruption();
  });
  const waits: boolean[] = [];
  input.observe.mockImplementation(async request => {
    waits.push(request.snapshotAtMs === undefined);
    // The Session takes the input only once it is back, after a snapshot would have answered.
    if (request.snapshotAtMs !== undefined) return { ok: true, sessionId, localId: request.localId, result: { kind: 'pending' } } as never;
    held.length = 0;
    return await observe(request);
  });
  const queueReads = vi.spyOn(axios, 'get').mockImplementation(async url => String(url).includes('/pending')
    ? { status: 200, data: { pending: held.map(localId => ({ localId, status: 'queued', deliveryStatus: { status: 'queued' } })) } }
    : await readSessionReadiness(String(url)));
  onTestFinished(() => queueReads.mockRestore());
  const coordinate = workflowDaemonProcess({ storage: kit, directory, sessionInput: input });
  await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope }))
    .rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
  expect(rowFor(kit, 'first')?.lifecycle).toBe('admitting');
  await expect(coordinate({ runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope }))
    .resolves.toMatchObject({ state: 'succeeded' });
  expect(rowFor(kit, 'first')).toMatchObject({ lifecycle: 'completed', attempt: '0' });
  expect(input.enqueue).toHaveBeenCalledOnce();
  expect(waits).toEqual([true]);
});

it.each(['success', 'failure', 'already-stopped', 'foreign-session', 'success-during-recovery'] as const)('keeps cancelled cold startup custody until its original operation answers (%s)', async outcome => {
  const directory = await projectDirectory();
  const runId = '61616161-6161-4161-8161-616161616161';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: [step('launch'), step('must-not-admit')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const scope = { accountId, machineId };
  // The installed spawn owner can refuse cancellation while its native launch is pending.
  const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId,
    generateOperationId: () => 'late-start' });
  let release!: () => void;
  const nativeOpen = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const launching = new Promise<void>(resolve => { started = resolve; });
  let launches = 0;
  const handler = createMachineSessionSpawnRpcHandler({ handlers: {
    stopSession: async () => { throw new Error('Cancelled startup retains its existing cleanup owner'); },
    spawnSession: async options => {
    launches++;
    started();
    await nativeOpen;
    if (outcome === 'failure') return { type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE', errorMessage: 'native launch refused' };
    if (options.sessionCreationTag) freshSessionCreationTags.set(options.sessionCreationTag, 'late-child');
    freshSessionRecords.set('late-child', createSessionRecordFixture({ id: 'late-child', encryptionMode: 'plain',
      active: outcome !== 'already-stopped',
      metadata: JSON.stringify({ ...buildCommittedLaunchMetadata({ options, directory, accountSettings: {} }),
        machineId: outcome === 'foreign-session' ? 'foreign-machine' : machineId }) }));
    authorizedConversations.set('late-child', directory);
    return { type: 'success', sessionId: 'late-child', sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
  } }, awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), getTrackedSessions: () => [{
    trackingKey: legacyPidSessionTrackingKey(101), pid: 101, startedBy: 'daemon', happySessionId: 'late-child',
    agentRuntimeDaemonServiceAuthorityFilePath: '/private/authority.json',
    agentRuntimeDaemonServiceSessionOpenAttestation: {
      request: { kind: 'create', sessionId: 'late-child', cwd: directory }, providerSessionId: 'native',
    },
  }], ...input }) });
  const sessionStartup: WorkflowSessionStartup = input => runObservedWorkflowSessionStartup(input, {
    serverId: 'server-1', machineId, observeExecution: operations.observeExecution, rpcContext: {},
    transport: operation => ({ spawn: async (request, options) => {
      operation.operationAcceptance?.accept({});
      return await handler(request, { ...options, localActionContext: operation });
    }, resolveSpawnSessionByNonce: async () => { throw new Error('must_not_replace_startup'); } }),
    observeOperation: async (target, options) => operations.handlers.getV2({ operationId: target.operationId,
      ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
      ...(options.includeSetupReview ? { includeSetupReview: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
    cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure: async () => {},
  });
  const sessionInput = sessionInputBoundary();
  const stops: string[] = [];
  let startupWaitAttached = false;
  const invoke = async (method: string, request: unknown, options?: Readonly<{ signal?: AbortSignal }>) => {
    if (method.endsWith('actionOperation.list.v2')) return await operations.handlers.listV2(request, options);
    if (method.endsWith('actionOperation.get.v2')) {
      if (request && typeof request === 'object' && 'waitForTerminal' in request && request.waitForTerminal === true) startupWaitAttached = true;
      return await operations.handlers.getV2(request, options);
    }
    if (method.endsWith('actionOperation.cancel.v1')) return await operations.handlers.cancel(request, options);
    throw new Error(`Unexpected retained-operation RPC: ${method}`);
  };
  const callExactMachineRpc = machineRpc.callExactMachineRpc;
  const callMachineRpc = machineRpc.callMachineRpc;
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request =>
    request.method.includes('actionOperation.')
      ? await invoke(request.method, request.request, request.signal ? { signal: request.signal } : undefined)
      : await callExactMachineRpc(request));
  vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async request => {
    if (request.method !== RPC_METHODS.STOP_SESSION) return await callMachineRpc(request);
    if (request.machineId !== machineId
      || !request.request || typeof request.request !== 'object' || !('sessionId' in request.request)
      || request.request.sessionId !== 'late-child') throw new Error('Wrong Session Stop wiring');
    const session = freshSessionRecords.get('late-child')!;
    stops.push(session.id);
    if (!session.active) return { status: 'not_found' };
    freshSessionRecords.set(session.id, { ...session, active: false });
    return { status: 'stopped' };
  });
  let claimed = false;
  let staleRecoveryRead = outcome === 'success-during-recovery';
  let releaseRecoveryRead = () => {};
  let recoveryReadStarted = () => {};
  const recoveryReadPending = new Promise<void>(resolve => { releaseRecoveryRead = resolve; });
  const recoveryReading = new Promise<void>(resolve => { recoveryReadStarted = resolve; });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v3/automations/worker/assignments')) return { data: { assignments: [],
      settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } } };
    if (url.endsWith('/v3/automations/worker/run-lifecycle')) return { data: { sources: [] } };
    return await readSessionReadiness(url);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
    if (url.endsWith('/discard') && url.includes('/v2/sessions/late-child/pending/')) {
      // This startup has not admitted an input. The real Pending owner returns
      // exact absence; physical Stop still has to confirm the child is stopped.
      throw Object.assign(new Error('not-found'), { isAxiosError: true, response: { status: 404, data: { error: 'not-found' } } });
    }
    if (url.endsWith('/v3/automations/runs/workflow-storage') && body && typeof body === 'object' && 'operation' in body) {
      if (body.operation === 'recovery.list' && staleRecoveryRead) {
        staleRecoveryRead = false;
        recoveryReadStarted();
        await recoveryReadPending;
        return { status: 200, data: { candidates: [] } };
      }
      return { status: 200, data: body.operation === 'recovery.list'
        ? { candidates: [{ run: kit.run(), parentAttempt: 1 }] }
        : await kit.execute(body as WorkflowRunStorageTestkitOperation) };
    }
    if (!url.endsWith('/v3/automations/runs/claim')) return await writeSessionReadiness(url, body);
    if (claimed) return { data: { run: null, automation: null, accountCurrentness: null } };
    claimed = true;
    return { data: AutomationV3WorkerClaimResponseSchema.parse({ run: { id: runId, automationId: null, attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: 0,
      recipeKind: 'workflow-v2', triggerRetired: false,
      origin: { kind: 'direct' }, triggerId: null,
      workflowAcceptedSnapshotEnvelope: acceptedEnvelope }, automation: null, accountCurrentness: currentness }) };
  });
  const recoveryController = new AbortController();
  const recover = createProductionDaemonWorkflowRuntime({ credentials: { token: 'token', encryption: null },
    accountId, serverId: 'server-1' }).createRecoveryForMachine({ machineId,
      machineAdmissionTransport: async () => { throw new Error('No new input'); },
      machineActionDirectTargetTransport: { machineId, invoke } });
  const worker = startConnectedAutomationWorker(startAutomationWorker, { token: 'token', credentials: { token: 'token', encryption: null }, machineId,
    coordinateWorkflowRun: workflowDaemonProcess({ storage: kit, sessionInput, directory, sessionStartup }),
    recoverWorkflowRuns: async () => await recover('control', recoveryController.signal) });
  try {
    const stalePass = outcome === 'success-during-recovery' ? recover('startup', recoveryController.signal) : undefined;
    if (stalePass) await recoveryReading;
    await worker.refreshAssignments();
    worker.handleServerUpdate({ id: 'queued', seq: 1, createdAt: 1, body: {
      t: 'automation-run-updated', runId, automationId: null, state: 'queued', scheduledAt: 1,
      startedAt: null, finishedAt: null, updatedAt: 1, machineId: null, targetMachineId: machineId,
    } });
    await launching;
    kit.requestControl('cancel_requested');
    worker.handleServerUpdate({ id: 'cancel', seq: 2, createdAt: 2, body: {
      t: 'automation-run-updated', runId, automationId: null, state: 'running', scheduledAt: 1,
      startedAt: 1, finishedAt: null, updatedAt: 2, machineId, targetMachineId: machineId,
      attempt: 1, workflowControl: 'cancel_requested',
    } });
    await expect.poll(async () => (await worker.liveWorkProducer.read()).items.length).toBe(0);
    releaseRecoveryRead();
    await stalePass;
    expect(operations.store.list(scope).items[0]).toMatchObject({ state: 'running', cancellation: 'unsupported' });
    expect(rowFor(kit, 'launch')).toMatchObject({ lifecycle: 'cancel_requested' });
    expect(kit.run().workflowCustodyState).toBe('pending');
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
    expect(launches).toBe(1);
    await expect.poll(() => startupWaitAttached).toBe(true);
    // Recovery's retained-operation wait is armed only after the worker deletes
    // this execution from its claim map. Empty material work alone could also
    // describe the trailing assignment refresh, so check after that handoff.
    expect(await worker.liveWorkProducer.read()).toEqual({ coverage: 'complete', items: [] });
    release();
    await operations.handlers.getV2({ operationId: 'late-start', waitForTerminal: true });
    if (outcome === 'foreign-session') {
      await recover('control', recoveryController.signal);
      expect(kit.run().workflowCustodyState).toBe('pending');
      expect(rowFor(kit, 'launch')?.lifecycle).toBe('cancel_requested');
      expect(stops).toEqual([]);
      expect(freshSessionRecords.get('late-child')?.active).toBe(true);
    } else {
      // No second control hint or explicit recovery call after the active claim releases.
      await expect.poll(() => kit.run().workflowCustodyState).toBe('settled');
      expect(kit.run().state).toBe('cancelled');
      expect(rowFor(kit, 'launch')?.lifecycle).toBe(outcome === 'failure' ? 'failed' : 'cancelled');
      expect([...new Set(stops)]).toEqual(outcome === 'failure' ? [] : ['late-child']);
      if (outcome !== 'failure') expect(openRowProgress(kit, rowFor(kit, 'launch')!)).toMatchObject({
        execution: { kind: 'session_ready', sessionId: 'late-child' }, reason: { code: 'workflow_startup_session_stopped' },
      });
    }
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
    expect(launches).toBe(1);
    // Late native success/refusal belongs to recovery, not a revived claim.
    expect(await worker.liveWorkProducer.read()).toEqual({ coverage: 'complete', items: [] });
  } finally {
    worker.stop();
    recoveryController.abort();
    releaseRecoveryRead();
    release();
    await operations.handlers.getV2({ operationId: 'late-start', waitForTerminal: true });
  }
});

async function deliverMuseToSshGuest(download: 'missing' | 'wrong-location' | 'installed') {
  const directory = await projectDirectory();
  const home = join(directory, 'guest');
  const tools = join(directory, 'bin');
  const launcher = join(directory, 'host-muse');
  await mkdir(join(home, '.local', 'bin'), { recursive: true });
  await mkdir(tools);
  await writeFile(launcher, '#!/bin/sh\n');
  for (const tool of ['bash', 'mkdir']) await symlink(`/bin/${tool}`, join(tools, tool));
  if (download !== 'missing') {
    // Curl is the vendor download boundary. Use the declared recipe with a fixture installer.
    const destination = download === 'installed' ? '.local/bin/muse' : 'muse';
    await writeFile(join(tools, 'curl'), `#!/bin/sh
/bin/cat <<'INSTALLER'
printf '#!/bin/sh\\n' > "$HOME/${destination}"
/bin/chmod +x "$HOME/${destination}"
INSTALLER
`, { mode: 0o755 });
  }
  const runtimeSpec = getAgentCliRuntimeSpec('muse');
  if (!runtimeSpec) throw new Error('Missing bundled Muse CLI declaration');
  const catalog = {
    contributes: { agentDefinitionsById: new Map([['muse', { runtimeSpec }]]) },
    acquireAgentCatalogEntry: async () => null,
  } as unknown as SessionTargetAgentCatalog;
  const cleanup: Array<() => Promise<void>> = [];
  const exec = (command: string) => new Promise<{ status: number; stdout: string; stderr: string }>((resolve, reject) => {
    // Match the managed target carrier: its command bytes run on stdin under sh -s.
    const child = spawn('/bin/sh', ['-s'], { env: { PATH: tools }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', reject).once('close', status => resolve({ status: status ?? 1, stdout, stderr }));
    child.stdin.on('error', reject).end(`${command}\n`);
  });
  try {
    const launch = await deliverSessionTargetLaunch({
      target: { id: 'managed:ssh-guest', home, platform: { os: 'linux', arch: 'x64', home },
        holderPath: join(home, 'holder'), helperPath: join(home, 'helper'), exec,
        putFile: async () => { throw new Error('The fixture has no credential files'); },
        openChannel: () => { throw new Error('The fixture has no launch environment overrides'); } },
      sessionKey: 'muse-launch', workspace: { hostRoot: join(directory, 'checkout'), targetRoot: home }, agentCommand: launcher,
      runnerEnvironment: {}, materializedRoot: null, requestAuthMaterializedRoot: null, agent: { id: 'muse', catalog },
      onSessionEnd: step => { cleanup.push(step); },
    });
    return launch.executables[launcher];
  } finally {
    for (const step of cleanup.reverse()) await step();
  }
}

it.skipIf(process.platform === 'win32')('locates Muse installed by its declared recipe in the SSH guest', async () => {
  expect(await deliverMuseToSshGuest('installed')).toMatch(/\/guest\/\.local\/bin\/muse$/u);
});

it.each([
  { ownReceiver: true, copyProjectFiles: false },
  { ownReceiver: false, copyProjectFiles: false },
  { ownReceiver: true, copyProjectFiles: true },
])('records a pooled fresh Session on an owned receiver only with a prepared workspace ($ownReceiver, $copyProjectFiles)', async ({ ownReceiver, copyProjectFiles }) => {
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414149';
  const remoteSessionId = 'owned-pool-session';
  const sessionInput = sessionInputBoundary({}, { sessionId: remoteSessionId });
  const receiver = 'worker-computer';
  const workerDirectory = '/worker-home';
  const poolId = '11111111-1111-4111-8111-111111111111';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null }, blocks: [step('launch')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition,
    newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId },
    ...(copyProjectFiles ? { projectFiles: { kind: 'copy_once' } } : {}) });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId, origin: { kind: 'direct' }, acceptedEnvelope });
  const resolvePool = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (!String(url).endsWith('/v1/machines/pools/resolve')) return await writeSessionReadiness(String(url), body);
    expect(body).toMatchObject({ purpose: 'workflow', poolId });
    const result = { kind: 'resolved', poolId, machineId: receiver, priorityTier: 0 };
    return { status: 200, data: result };
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (!String(url).endsWith(`/v1/machines/${receiver}`)) return await readSessionReadiness(String(url));
    return { status: 200, data: { machine: { id: receiver, kind: 'persistent', active: true, managedMachineRef: null, revokedAt: null, replacedByMachineId: null, access: {
      role: ownReceiver ? 'manage' : 'use', accessState: 'ready', resourceMode: 'plain',
      custodian: { accountId: ownReceiver ? accountId : 'foreign-owner', displayName: 'Worker owner' },
    } } } };
  });
  const prepare = vi.fn(async () => ({ ok: true as const, preparedTarget: { ok: true as const, directory: workerDirectory,
    directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null } }));
  const committedStarts: unknown[] = [];
  const remote: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['remoteSessionStartup']> = async request => {
    const row = rowFor(kit, 'launch')!;
    committedStarts.push({ request, workspace: openRowProgress(kit, row).workspace, invocationId: row.id });
    const session = createSessionRecordFixture({ id: remoteSessionId, active: true, encryptionMode: 'plain',
      machineId: receiver, metadata: JSON.stringify({ machineId: receiver, path: workerDirectory,
        claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) });
    freshSessionRecords.set(session.id, session);
    return session.id;
  };
  const coordinate = workflowDaemonProcess({ storage: kit, directory, sessionInput, remoteSessionStartup: remote, prepareFreshSessionTarget: prepare });
  const outcome = await coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
  expect(resolvePool.mock.calls.filter(([url]) => String(url).endsWith('/v1/machines/pools/resolve'))).toHaveLength(1);
  if (!ownReceiver || copyProjectFiles) {
    expect(prepare).not.toHaveBeenCalled();
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(committedStarts).toHaveLength(0);
    expect(openRowProgress(kit, rowFor(kit, 'launch')!).reason).toMatchObject({ code: copyProjectFiles ? 'project_files_copy_unavailable' : 'target_unavailable' });
    return;
  }
  expect(outcome).toMatchObject({ state: 'succeeded' });
  expect(sessionInput.enqueue).toHaveBeenCalledOnce();
  expect(sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({
    sessionId: remoteSessionId, targetMachineId: receiver,
  }));
  const invocationId = rowFor(kit, 'launch')!.id;
  const creationKey = `workflow:${runId}:${invocationId}`;
  expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ executionTarget: { serverId: 'stable-home', machineId: receiver },
    directory: { kind: 'path', path: '~' } }));
  expect(committedStarts).toEqual([{ invocationId,
    request: expect.objectContaining({ invocationId, input: expect.objectContaining({
      executionTarget: { serverId: 'stable-home', machineId: receiver }, directory: { kind: 'path', path: workerDirectory }, creationKey,
    }) }),
    workspace: expect.objectContaining({ descriptor: expect.objectContaining({ machineId: receiver, directory: workerDirectory }), sessionCreationKey: creationKey }),
  }]);
});

it.each(['ui', 'rpc', 'mcp', 'api'] as const)('uses the admitted %s starter for both fresh Sessions from a direct pooled Workflow', async surface => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const poolId = randomUUID();
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: ['first', 'later'].map(id => step(id, { inputMode: 'none', execution: { conversation: { kind: 'fresh' } },
      document: { text: '', references: [], attachments: [] } })),
  };
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' } });
  const definitions = { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Pooled Workflow' } }) };
  const stores = new Map([[runId, storage]]);
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, definitions,
    storage: { execute: (operation, options) => {
      const target = stores.get(operation.runId);
      if (!target) throw new Error(`Unexpected Run ${operation.runId}`);
      return target.execute(operation, options);
    } },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true, definitions, runs: owner });
  await expect(actions({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
    input: { runId, source: { kind: 'saved', definitionId, revision },
      newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId } },
    context: { surface, authority: surface === 'ui' ? 'present_user' : 'account_automation',
      callerPermissionMode: 'safe-yolo', serverId: 'stable-home',
      actionCaller: surface === 'rpc' ? { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } : { kind: 'host' },
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
    } })).resolves.toMatchObject({ admission: 'created' });

  const events: string[] = [];
  let room = false;
  const placement = { kind: 'resolved', poolId, machineId, priorityTier: 0 };
  vi.mocked(axios.post).mockImplementation(async (url, body) => {
    if (String(url).endsWith('/v1/machines/pools/resolve')) {
      events.push('press');
      return { status: 200, data: placement };
    }
    if (!String(url).endsWith('/v1/machines/pools/workflow-placement')) return await writeSessionReadiness(String(url), body);
    if (body.operation === 'select') {
      events.push('select');
      const result = room ? placement : { kind: 'waiting_for_capacity', poolId, blockers: [{ machineId, reason: 'machine_busy' }] };
      return { status: 200, data: { kind: 'selected', results: [result] } };
    }
    expect(body).toMatchObject({ operation: 'wait', poolId, blockers: [{ machineId, reason: 'machine_busy' }] });
    events.push('room');
    room = true;
    return { status: 200, data: { kind: 'changed' } };
  });
  const run = async (targetRunId: string, targetStorage: typeof storage) => {
    const sessionStartup: WorkflowSessionStartup = async () => {
      events.push('start');
      room = false;
      const id = randomUUID();
      freshSessionRecords.set(id, createSessionRecordFixture({ id, active: true, machineId, encryptionMode: 'plain',
        metadata: JSON.stringify({ machineId, path: directory, claudeSessionId: id }),
        origin: { kind: 'run_step', runId: targetRunId }, workDepth: 1 }));
      return { sessionId: id };
    };
    const coordinate = workflowDaemonProcess({ directory, storage: targetStorage, sessionInput: sessionInputBoundary(), sessionStartup });
    await expect(coordinate({ runId: targetRunId, attempt: 0, expectedRevision: targetStorage.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: targetStorage.acceptedEnvelope()! })).resolves.toMatchObject({ state: 'succeeded' });
  };
  const personPlacement = ['press', 'start', 'press', 'start'];
  await run(runId, storage);
  expect(events).toEqual(surface === 'ui' ? personPlacement
    : ['select', 'room', 'select', 'start', 'select', 'room', 'select', 'start']);

  if (surface === 'mcp') {
    const replayId = randomUUID();
    const replayStorage = createWorkflowRunStorageTestkit({ runId: replayId, accountId, machineId, origin: { kind: 'direct' } });
    stores.set(replayId, replayStorage);
    const prepared = prepareWorkflowRunStartV1({ definition, replay: { runId } });
    const target = { kind: 'machine' as const, machineId, project: { machineId, directory } };
    // Supply the authenticated Home boundary used when the person presses Run again.
    const replayAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-replay', binding: {
      serverIdentityId: 'stable-home', accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 0 },
      machineId, installationId: 'workflow-installation', actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      requestId: 'person-run-again', requestEnvelopeDigest: 'a'.repeat(43), target,
    } });
    await expect(actions({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      input: { runId: replayId, source: prepared.source },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo', serverId: 'stable-home',
        actionCaller: { kind: 'host' }, externalActionTarget: target,
        externalActionExecutionAuthorization: { ...replayAuthorization, requesterAccountProjection: {
          accountId, serverId: 'stable-home', accountEncryptionMode: 'plain',
          projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes }),
          isCurrent: async () => true, readArtifact: async () => null,
        } },
      } })).resolves.toMatchObject({ admission: 'created' });
    events.length = 0;
    await run(replayId, replayStorage);
    expect(events).toEqual(personPlacement);
  }
});


it.each(['Try again', 'automatic retry', 'Try again after the Agent exits'] as const)(
'starts exactly one replacement Session on the receiver after %s', async retryMode => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const receiver = 'retry-receiver';
  const poolId = randomUUID();
  const receiverDirectory = '/receiver-project';
  const remoteSessionId = 'retry-receiver-session';
  const crashedSessionId = 'retry-crashed-session';
  const crashed = retryMode === 'Try again after the Agent exits';
  const manual = retryMode !== 'automatic retry';
  const firstRefusal = crashed ? 'acp_process_exited' : manual ? 'target_unavailable' : 'ETIMEDOUT';
  const poolWorkerStart = { startOrigin: 'automatic', poolId, minimumFreeMemoryPercent: 40 };
  const launch = step('launch', manual && !crashed ? {} : { retry: { maxAttempts: 2, allowSideEffects: true } });
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory,
    definition: { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
      blocks: manual ? [launch] : [{
        kind: 'loop', id: 'batch', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'fail_stop',
          items: { kind: 'literal', value: [0] } }, body: [launch],
      }] },
    newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId },
  });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId, origin: { kind: 'direct' }, acceptedEnvelope });
  const placement = { kind: 'resolved', poolId, machineId: receiver, priorityTier: 0 };
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (String(url).endsWith('/v1/machines/pools/resolve')) return { status: 200, data: placement };
    if (String(url).endsWith('/v1/machines/pools/workflow-placement')) {
      expect(body).toMatchObject({ operation: 'select', poolId, requestKeys: [expect.any(String)] });
      return { status: 200, data: { kind: 'selected', results: [{ ...placement, poolWorkerStart }] } };
    }
    return await writeSessionReadiness(String(url), body);
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => String(url).endsWith(`/v1/machines/${receiver}`)
    ? { status: 200, data: { machine: { id: receiver, kind: 'persistent', active: true, managedMachineRef: null,
      revokedAt: null, replacedByMachineId: null, access: { role: 'manage', accessState: 'ready', resourceMode: 'plain',
        custodian: { accountId, displayName: 'Owner' } } } } }
    : await readSessionReadiness(String(url)));
  const prepareFreshSessionTarget = vi.fn(async () => ({ ok: true as const, preparedTarget: { ok: true as const,
    directory: receiverDirectory, directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null } }));
  const resolveEncryption = async () => ({ kind: 'available' as const, witness: currentness });
  const readAdmission = createWorkflowActionAdmissionReader({ storage, nativeAccountId: accountId, resolveEncryption });
  const credentials = { token: 'token', encryption: null };
  const admittedKeys: string[] = [];
  const created: string[] = [];
  const firstOperation = (creationKey: string, state: 'running' | 'failed') => ActionOperationSnapshotV1Schema.parse({
    version: 1, title: 'Start a Session', actionId: 'session.spawn_new', operationId: 'retry-first-start', revision: state === 'running' ? 1 : 2,
    scope: { accountId, machineId: receiver }, requestId: creationKey, createdAt: 1, startedAt: 1, cancellation: 'supported',
    ...(state === 'running' ? { state } : { state, settledAt: 2, error: { errorCode: firstRefusal, error: firstRefusal } }),
  });
  const remoteSessionStartup: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['remoteSessionStartup']> = async request => {
    // At the transport boundary Home supplies the signed leaf reference. The
    // real receiver opens the stored invocation and decides whether it fits.
    const requestId = request.input.creationKey;
    const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-leaf',
      binding: { serverIdentityId: 'stable-home', accountId, custodianAccountId: accountId,
        authentication: { kind: 'account', tokenEpoch: 0 }, machineId: receiver, installationId: 'receiver-installation',
        requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
        target: { kind: 'machine', machineId: receiver }, actionId: 'session.spawn_new',
        workflowActionOrigin: { runId, requestId, sessionStartLeaf: { invocationId: request.invocationId } },
        workflowSessionStartAdmission: { publisherMachineId: machineId, requesterOwnsPublisher: true },
      } });
    const context = { ...request.context, externalActionExecutionAuthorization };
    const admission = await readAdmission({ runId, context });
    const start = admission && await readWorkflowSessionStartAdmission({ admission, context, openedInput: request.input,
      machineId: receiver, teamRead: { credentials, serverId: 'stable-home', serverHttpBaseUrl: 'https://home.test' } });
    if (!start) throw new WorkflowSessionCompositionError('target_unavailable');
    admittedKeys.push(requestId);
    if (admittedKeys.length === 1 && !crashed) {
      expect(start.input.poolWorkerStart).toEqual(manual ? undefined : poolWorkerStart);
      await request.onObservation?.(firstOperation(requestId, manual ? 'running' : 'failed'));
      throw new WorkflowSessionCompositionError(firstRefusal);
    }
    expect(start.input.poolWorkerStart).toBeUndefined();
    const sessionId = crashed && admittedKeys.length === 1 ? crashedSessionId : remoteSessionId;
    created.push(sessionId);
    freshSessionRecords.set(sessionId, createSessionRecordFixture({ id: sessionId, active: true,
      encryptionMode: 'plain', machineId: receiver, metadata: JSON.stringify({ machineId: receiver, path: receiverDirectory,
        claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) }));
    return sessionId;
  };
  const sessionInput = sessionInputBoundary({}, { sessionId: remoteSessionId });
  if (crashed) {
    sessionInput.observe.mockImplementationOnce(async ({ localId }) => ({
      ok: true, sessionId: crashedSessionId, localId,
      result: { kind: 'failed', message: 'The agent process exited with code 23. The input’s effect is unknown.',
        runtimeIssueV1: {
          v: 1, scope: 'primary_session', status: 'failed', source: 'agent_process_exit', code: 'acp_process_exited',
          occurredAt: 100, failureCause: { code: 'acp_process_exited', phase: 'turn', failureReason: 'unknown', providerErrorCode: 23 },
        } },
    }));
  }
  const coordinate = workflowDaemonProcess({ storage, directory, sessionInput, remoteSessionStartup, prepareFreshSessionTarget });
  const claim = { runId, accountCurrentness: currentness, acceptedEnvelope };
  let retriedId: string | undefined;
  if (manual) {
    await expect(coordinate({ ...claim, attempt: 0, expectedRevision: 0 })).resolves.toMatchObject({ state: 'interrupted', reason: firstRefusal });
    expect(admittedKeys).toHaveLength(1);
    expect(created).toEqual(crashed ? [crashedSessionId] : []);
    expect(sessionInput.enqueue).toHaveBeenCalledTimes(crashed ? 1 : 0);
    const prior = rowFor(storage, 'launch')!;
    expect(prior.lifecycle).toBe('failed');
    if (crashed) {
      freshSessionRecords.delete(crashedSessionId);
      expect(openRowProgress(storage, prior)).toMatchObject({
        reason: { code: 'acp_process_exited', runtimeIssueV1: { failureCause: { providerErrorCode: 23 } } },
        uncertainPriorEffects: { activity: 'stopped' },
      });
    }
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage, definitions: unexpectedWorkflowDefinitions(), resolveEncryption,
      observeRecovery: ({ index, progress }) => observeWorkflowInvocationRecoveryEvidence({
        runId, invocationRecordId: index.id, machineId, credentials, progress,
        getRun: async () => { throw new Error('No execution Run was created'); },
        getOperation: async () => ({ kind: 'found', operation: firstOperation(admittedKeys[0]!, 'failed') }),
      }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    if (crashed) {
      const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
        actionId: 'workflow.run.invocations.get', context, input: { runId, invocationId: prior.id },
      }));
      expect(detail.invocation.recoveryAvailability).toMatchObject({
        reattach: { kind: 'unavailable' }, retry: { kind: 'available', causalInvocationIds: [prior.id] },
        continueFreshAgent: { kind: 'available' },
      });
    }
    const retryWithAcknowledgement = (acknowledgeUncertainPriorEffects?: true) => owner.execute({
      actionId: 'workflow.run.invocations.retry',
      context,
      input: { runId, expectedRevision: storage.run().revision, invocation: { recordId: prior.id },
        causalInvocationIds: [prior.id], conversation: 'fresh_agent', input: { kind: 'original' },
        ...(acknowledgeUncertainPriorEffects ? { acknowledgeUncertainPriorEffects } : {}) },
    });
    if (crashed) {
      await expect(retryWithAcknowledgement()).rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
      expect(sessionInput.enqueue).toHaveBeenCalledOnce();
    }
    const retry = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry']
      .parse(await retryWithAcknowledgement(crashed ? true : undefined));
    expect(retry.disposition).toBe('accepted');
    retriedId = retry.invocation.id;
    await storage.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: storage.run().revision,
      state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
  }
  const outcome = await coordinate({ ...claim, attempt: manual ? 1 : 0, expectedRevision: storage.run().revision });
  const leaves = storage.rows().filter(({ index }) => openRowProgress(storage, index).invocationPath.blockId === 'launch');
  const attemptsSummary = leaves.map(({ index }) => ({
    attempt: index.attempt, lifecycle: index.lifecycle, reason: openRowProgress(storage, index).reason?.code,
  }));
  expect(outcome, JSON.stringify({ outcome, admittedKeys, attempts: attemptsSummary })).toMatchObject({ state: 'succeeded' });
  const attempts = storage.rows().map(({ index }) => index).filter(index => openRowProgress(storage, index).invocationPath.blockId === 'launch');
  const first = attempts.find(index => index.attempt === '0')!;
  const retried = attempts.find(index => index.attempt === '1')!;
  if (retriedId) expect(retried.id).toBe(retriedId);
  expect(admittedKeys).toEqual([first, retried].map(index => readWorkflowStepSessionCreationKey(runId, index.id)));
  expect(openRowProgress(storage, first).workspace?.sessionCreationKey).toBe(admittedKeys[0]);
  expect(openRowProgress(storage, retried).workspace).toMatchObject({
    descriptor: { machineId: receiver, directory: receiverDirectory }, sessionCreationKey: admittedKeys[1],
  });
  if (!crashed) expect(prepareFreshSessionTarget).toHaveBeenCalledOnce();
  expect(created).toEqual(crashed ? [crashedSessionId, remoteSessionId] : [remoteSessionId]);
  expect(sessionInput.enqueue).toHaveBeenCalledTimes(crashed ? 2 : 1);
  expect(sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: remoteSessionId, targetMachineId: receiver }));
});

it.each([
  { count: 2, mode: 'plain', restart: false, stop: false },
  { count: 20, mode: 'e2ee', restart: true, stop: false },
  { count: 1, mode: 'plain', restart: true, stop: false, selectLeadAfterWait: true },
  { count: 1, mode: 'plain', restart: true, stop: false, starter: 'schedule' },
  { count: 1, mode: 'plain', restart: true, stop: false, starter: 'token' },
  { count: 2, mode: 'plain', restart: false, stop: true },
  { count: 2, mode: 'plain', restart: true, stop: false, receiverRefuses: true },
  { count: 2, mode: 'plain', restart: false, stop: false, receiverRefuses: true, lostReply: true },
  { count: 2, mode: 'plain', restart: false, stop: true, receiverRefuses: true },
  { count: 2, mode: 'plain', restart: false, stop: false, editWaiting: true },
  { count: 1, mode: 'plain', restart: false, stop: false, cutWait: true },
  { count: 1, mode: 'plain', restart: false, stop: false, receiverRefuses: true, chosenWaitCut: true },
  { count: 1, mode: 'plain', restart: false, stop: false, poolEmptied: true },
  { count: 1, mode: 'plain', restart: false, stop: false, homeShutdown: true },
  { count: 1, mode: 'plain', restart: false, stop: false, receiverRefuses: true, homeShutdown: true },
  { count: 1, mode: 'plain', restart: false, stop: false, refusal: { status: 401, data: { error: 'invalid_token' }, code: 'invalid_token' } },
  { count: 1, mode: 'plain', restart: false, stop: false, refusal: { status: 403, data: { error: 'forbidden' }, code: 'forbidden' } },
  { count: 1, mode: 'plain', restart: false, stop: false, refusal: { status: 404, data: { error: 'not_found' }, code: 'not_found' } },
  { count: 1, mode: 'plain', restart: false, stop: false, receiverRefuses: true,
    refusal: { status: 400, data: { code: 'member_machine_not_eligible', machineIds: ['pool-worker'] }, code: 'member_machine_not_eligible' } },
  { count: 1, mode: 'plain', restart: false, stop: false, localRefusal: true },
  { count: 1, mode: 'plain', restart: false, stop: false, receiverRefuses: true, homeAlreadyHasRoom: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker offline' },
  { count: 1, mode: 'plain', restart: false, stop: true, startupFault: 'worker offline' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down' },
  { count: 1, mode: 'plain', restart: false, stop: true, startupFault: 'worker shutting down' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', loseReceiverWaitReply: true, lostReply: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', receiverAlreadyBack: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'worker shutting down', shutdownOutcomeUnproven: true },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'Home offline' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'target preparation offline' },
  { count: 1, mode: 'plain', restart: false, stop: false, startupFault: 'reply lost before discovery' },
] as const)('waits once for a batch of $count fresh $mode Sessions (restart=$restart, starter=$starter, stop=$stop, receiver refuses=$receiverRefuses, lost reply=$lostReply, edit=$editWaiting, cut wait=$cutWait, chosen wait cut=$chosenWaitCut, pool emptied=$poolEmptied, local refusal=$localRefusal, Home room=$homeAlreadyHasRoom, lead chosen after wait=$selectLeadAfterWait, Home shutdown=$homeShutdown, refusal=$refusal, startup fault=$startupFault, wait reply lost=$loseReceiverWaitReply, receiver already back=$receiverAlreadyBack, shutdown outcome unproven=$shutdownOutcomeUnproven)', async ({ count, mode, restart, stop, ...scenario }) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const poolId = randomUUID();
  const localRefusal = 'localRefusal' in scenario;
  const selectLeadAfterWait = 'selectLeadAfterWait' in scenario;
  const starter = 'starter' in scenario ? scenario.starter : undefined;
  const localReceiver = localRefusal || selectLeadAfterWait || starter !== undefined;
  const receiver = localReceiver ? machineId : 'pool-worker';
  const requester = 'workflow-requester';
  const { encryption, prepare, accountSecret } = await createDirectRunKeyFixture(mode, 1, requester);
  const { runCrypto, keyCensus } = await prepare(runId, 3);
  const credentials: StoredCredentials = {
    token: `header.${Buffer.from(JSON.stringify({ sub: requester })).toString('base64url')}.signature`,
    encryption: mode === 'e2ee' ? { type: 'legacy', secret: accountSecret } : null,
  };
  const editWaiting = 'editWaiting' in scenario;
  const launch = step('launch', { ...(editWaiting ? {} : { inputMode: 'none' }), execution: { conversation: { kind: 'fresh' } },
    document: { text: editWaiting ? 'old-settings' : '', references: [], attachments: [] } });
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: starter ? [launch] : [{ kind: 'loop', id: 'batch', repetition: { kind: 'items', execution: editWaiting ? 'sequential' : 'parallel', failurePolicy: 'fail_stop',
      items: { kind: 'literal', value: Array.from({ length: count }, (_, index) => index) } },
      body: [launch] }],
  };
  const origin = starter === 'schedule' ? { kind: 'automation' as const, automationId: randomUUID(),
    cause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId: 'schedule', triggerRevision: 1, triggerKind: 'schedule',
      occurrenceKey: 'A'.repeat(43), occurredAt: 1, evidence: { scheduledFor: 1 } }) } : { kind: 'direct' as const };
  const acceptedAuthorization: WorkflowAcceptedAuthorizationV1 | undefined = starter === 'token' ? {
    ...authorization, principal: { kind: 'api', accountId: requester, principalId: requester, credentialId: 'api-token' },
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'accepted-api-root', binding: {
      serverIdentityId: 'stable-home', accountId: requester, principalId: requester, credentialId: 'api-token',
      grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: requester, machineId, installationId: 'workflow-installation',
      actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId: 'accepted-api-start', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId },
    } }),
  } : undefined;
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, accountId: requester, runCrypto,
    authorization: acceptedAuthorization,
    ...(origin.kind === 'automation' ? { scheduledBy: { automationId: origin.automationId, cause: origin.cause } } : {}),
    newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId } });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId: requester, origin, acceptedEnvelope, keyCensus });
  const capacityWait: MachinePoolCapacityWaitV1 = { kind: 'waiting_for_capacity', poolId, blockers: [
    { machineId: receiver, reason: 'machine_busy' },
    ...(selectLeadAfterWait ? [{ machineId: 'pool-worker', reason: 'machine_busy' as const }] : []),
  ] };
  const poolWorkerStart = { startOrigin: 'automatic', poolId, minimumFreeMemoryPercent: 40 } as const;
  const batches: string[][] = [];
  const observers: AbortSignal[] = [];
  const receiverRefuses = 'receiverRefuses' in scenario;
  const startupFault = 'startupFault' in scenario ? scenario.startupFault : undefined;
  const workerShuttingDown = startupFault === 'worker shutting down';
  const loseReceiverWaitReply = 'loseReceiverWaitReply' in scenario;
  const receiverAlreadyBack = 'receiverAlreadyBack' in scenario;
  const shutdownOutcomeUnproven = 'shutdownOutcomeUnproven' in scenario;
  const lostReply = 'lostReply' in scenario;
  const cutWait = 'cutWait' in scenario;
  const chosenWaitCut = 'chosenWaitCut' in scenario;
  const homeShutdown = 'homeShutdown' in scenario;
  const refusal = 'refusal' in scenario ? scenario.refusal : undefined;
  const poolEmptied = 'poolEmptied' in scenario;
  const homeAlreadyHasRoom = 'homeAlreadyHasRoom' in scenario;
  let room = receiverRefuses || localRefusal;
  let deliveryAttempts = 0;
  let workerFull = localRefusal || starter !== undefined;
  const workers = createStartingMachinePoolWorkers({ machineId: () => receiver, readPressure: () => workerFull ? 'full' : 'room' });
  const roomAvailable = Promise.withResolvers<void>();
  const receiverRecovered = Promise.withResolvers<void>();
  vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
    if (String(url).endsWith(`/${SESSION_SPAWN_NEW_ACTION_ID_V1}`)) {
      deliveryAttempts++;
      if (startupFault === 'reply lost before discovery') throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      return { status: 409, data: { error: 'invalid_request', code: 'target_unavailable',
        diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } };
    }
    if (String(url).endsWith('/v1/machines/pools/resolve')) {
      throw new Error('automatic batch unexpectedly used the single placement endpoint');
    }
    if (!String(url).endsWith('/v1/machines/pools/workflow-placement')) return await writeSessionReadiness(String(url), body);
    expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    if (body.operation === 'select') {
      batches.push(body.requestKeys);
      if (cutWait && observers.length < 3 && batches.length > 1) {
        throw new Error('Workflow selected before its interrupted hold completed');
      }
      if (poolEmptied && batches.length > 1) {
        return { status: 200, data: { kind: 'selected', results: [
          { kind: 'unavailable', poolId, reason: 'no_available_machine' },
        ] } };
      }
      const results = room ? body.requestKeys.map(() => ({ kind: 'resolved', poolId, machineId: receiver,
        priorityTier: 0, poolWorkerStart })) : [capacityWait];
      return { status: 200, data: { kind: 'selected', results } };
    }
    const waitingForReceiver = startupFault !== undefined && observers.length > 0;
    const committed = receiverRefuses || localRefusal || waitingForReceiver || (starter !== undefined && room);
    expect(body).toEqual({ operation: 'wait', poolId, blockers: capacityWait.blockers,
      ...(committed || starter === 'token' ? { allowedMachineIds: [receiver] } : {}),
      ...(committed ? { committed: true } : {}) });
    if (starter && room) return { status: 200, data: { kind: 'changed' } };
    const signal = options?.signal as AbortSignal;
    observers.push(signal);
    if (waitingForReceiver && receiverAlreadyBack) return { status: 200, data: { kind: 'changed' } };
    if (loseReceiverWaitReply && observers.length === 2) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    if (startupFault === 'Home offline' && observers.length === 2) {
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    }
    if (refusal) {
      if (observers.length !== 1) throw new Error('Workflow retried a permanent Home refusal');
      return { status: refusal.status, data: refusal.data };
    }
    if (homeShutdown && observers.length === 1) {
      return { status: 200, data: { kind: 'server_shutdown' } };
    }
    if ((cutWait || chosenWaitCut) && observers.length === 1) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    if (cutWait && observers.length === 2) return { status: 524, data: '<html>Origin timed out</html>' };
    if (homeAlreadyHasRoom) return { status: 200, data: { kind: 'changed' } };
    const aborted = Promise.withResolvers<void>();
    signal.addEventListener('abort', () => aborted.resolve(), { once: true });
    await Promise.race([waitingForReceiver ? receiverRecovered.promise : roomAvailable.promise, aborted.promise]);
    signal.throwIfAborted();
    return { status: 200, data: { kind: 'changed' } };
  });
  vi.mocked(axios.get).mockImplementation(async url => {
    if (!String(url).endsWith(`/v1/machines/${receiver}`)) return await readSessionReadiness(String(url));
    return { status: 200, data: { machine: { id: receiver, kind: 'persistent', active: true,
      managedMachineRef: null, revokedAt: null, replacedByMachineId: null, access: {
        role: 'manage', accessState: 'ready', resourceMode: mode,
        custodian: { accountId: requester, displayName: 'Requester' },
      } } } };
  });
  const dispatches = new Map<string, string>();
  const remote: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['remoteSessionStartup']> = async request => {
    const row = kit.rows().find(({ index }) => index.id === request.invocationId)?.index;
    expect(row).toBeDefined();
    const progress = openRowProgress(kit, row!, runCrypto);
    expect(progress.workspace).toMatchObject({ descriptor: { machineId: receiver, directory },
      sessionCreationKey: request.input.creationKey, poolWorkerStart });
    expect(dispatches.has(request.invocationId)).toBe(false);
    const id = randomUUID();
    dispatches.set(request.invocationId, id);
    const sessionCreationTag = deriveWorkflowSessionCreationTag('stable-home', runId, request.input.creationKey);
    const sessionCreationCorrespondenceV1 = buildSessionCreationCorrespondence({
      identity: { sessionCreationTag },
      recipe: {
        execution: { machineId: receiver, directory: { kind: 'path', path: directory } },
        organization: { folderId: null, tagIds: [] },
        agentTarget,
      },
    });
    freshSessionCreationTags.set(sessionCreationTag, id);
    const metadata = { machineId: receiver, path: directory, claudeSessionId: id, sessionCreationCorrespondenceV1,
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } };
    freshSessionRecords.set(id, createSessionRecordFixture({ id, active: true, machineId: receiver, encryptionMode: mode,
      metadata: mode === 'e2ee' ? encodeBase64(encryptLegacy(metadata, accountSecret)) : JSON.stringify(metadata),
      origin: { kind: 'run_step', runId }, workDepth: 1 }));
    return id;
  };
  const startKeys: string[] = [];
  const attemptTimes: number[] = [];
  const local: WorkflowSessionStartup = async input => {
    startKeys.push(input.creationKey);
    expect(input.request).toMatchObject({ machineId: receiver, directory, spawnNonce: input.creationKey, poolWorkerStart });
    const admission = workers.begin(Symbol(), input.request.poolWorkerStart);
    if (!admission.admitted) throw Object.assign(new Error(admission.wait.kind), {
      code: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, details: { errorDetail: admission.wait },
    });
    const row = leaves()[0]?.index;
    if (!row || dispatches.size > 0) throw new Error('unexpected_local_start');
    const id = randomUUID();
    dispatches.set(row.id, id);
    freshSessionRecords.set(id, createSessionRecordFixture({ id, active: true, machineId: receiver, encryptionMode: 'plain',
      metadata: JSON.stringify({ machineId: receiver, path: directory, claudeSessionId: id }),
      origin: { kind: 'run_step', runId }, workDepth: 1 }));
    return { sessionId: id };
  };
  const refusals = new Map<string, ReturnType<typeof ActionOperationSnapshotV1Schema.parse>>();
  const remoteWithNativeReceipt = () => createWorkflowRemoteSessionStartup({
    accountId: requester,
    dispatch: async request => {
      const row = kit.rows().find(({ index }) => index.id === request.invocationId)?.index;
      expect(row).toBeDefined();
      const requestId = request.input.creationKey;
      startKeys.push(requestId);
      expect(request.input).toMatchObject({
        directory: { kind: 'path', path: directory },
        executionTarget: { serverId: 'stable-home', machineId: receiver },
      });
      expect(openRowProgress(kit, row!, runCrypto).workspace).toMatchObject({
        descriptor: { machineId: receiver, directory }, sessionCreationKey: requestId, poolWorkerStart,
      });
      if (startupFault && startKeys.length === 1) {
        if (startupFault === 'Home offline') throw projectRequesterHomeReadFailure(
          Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        );
        if (startupFault === 'worker offline' || startupFault === 'reply lost before discovery') {
          const envelope = { v: 1 as const, requestId, input: request.input };
          return await deliverExternalActionRequest({ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
            serverHttpBaseUrl: 'http://fixture-home.test', body: envelope, envelope, headers: {},
            isCurrent: async () => true, signal: request.context.signal });
        }
      }
      const operationId = randomUUID();
      const refusedForShutdown = workerShuttingDown && startKeys.length === 1;
      const first = !startupFault && !refusals.has(requestId);
      if (homeAlreadyHasRoom) {
        attemptTimes.push(performance.now());
        if (attemptTimes.length > 3) throw new Error('receiver retried without room');
      }
      const id = first || refusedForShutdown || homeAlreadyHasRoom && attemptTimes.length < 3 ? undefined : await remote(request);
      if (id && lostReply) return { ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' };
      const shutdownRefusal = async () => {
        const drain = createDaemonAdmissionDrain();
        drain.beginShutdown();
        const code = await waitForSessionSpawnAdmission(drain, request.context.signal);
        if (!code) throw new Error('Expected the receiver admission owner to refuse startup');
        return projectSessionSpawnFailure(shutdownOutcomeUnproven
          ? projectDaemonSpawnUnavailable(code, SESSION_PREPARATION_FAILURE_PREVIEWS[code])
          : projectSessionSpawnAdmissionRefusal(code, receiver, poolWorkerStart));
      };
      const result: SessionSpawnNewActionResultV1 = id
        ? { type: 'success', disposition: 'created', sessionId: id, executionTarget: request.input.executionTarget,
          organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' } }
        : refusedForShutdown ? await shutdownRefusal()
          : { type: 'error', code: 'waiting_for_capacity', retryable: true, effectAttempted: false, details: capacityWait };
      refusals.set(requestId, ActionOperationSnapshotV1Schema.parse({
        version: 1, title: 'Start Session', operationId, revision: 2, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
        state: id ? 'succeeded' : 'failed', scope: { accountId: requester, machineId: receiver }, requestId,
        createdAt: 1, startedAt: 1, settledAt: 2, cancellation: 'supported', result,
        ...(result.type === 'error' ? { error: projectSessionSpawnNewRefusalFailureV1(result) } : {}),
      }));
      return { ok: true, result: { status: 'accepted', machineId: receiver, operationId } };
    },
    observe: async ({ operationId }, mode) => {
      const operation = [...refusals.values()].find(record => record.operationId === operationId);
      if (!operation) throw new Error('unknown_fixture_operation');
      return { kind: 'found', operation: mode === 'get'
        ? ActionOperationSnapshotV1Schema.parse({ ...operation, state: 'running', settledAt: undefined, result: undefined, error: undefined })
        : operation };
    },
    discover: async request => await findCommittedWorkflowStartupSession({
      ...request, credentials, serverId: 'server-1', serverIdentityId: 'stable-home',
    }),
  });
  let failedPreparation = false;
  const prepareTarget = createPrepareSessionSpawnTarget({ credentials }, async () => {
    if (startupFault === 'target preparation offline' && !failedPreparation) {
      failedPreparation = true;
      throw createRpcCallError({ error: 'target_unavailable', errorCode: 'target_unavailable', effectAttempted: false,
        machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } });
    }
    return { ok: true, directory, directoryKind: 'path', directoryCreationRequired: false, checkout: null };
  });
  const sessionInput = sessionInputBoundary();
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const start = () => {
    const controller = new AbortController();
    const coordinate = workflowDaemonProcess({ storage: kit, directory, accountId: requester, credentials, encryption,
      sessionInput, remoteSessionStartup: receiverRefuses || startupFault ? remoteWithNativeReceipt() : remote,
      ...(localReceiver ? { sessionStartup: local } : {}), prepareFreshSessionTarget: prepareTarget });
    const settled = coordinate({ runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: encryption.witness, acceptedEnvelope, signal: controller.signal,
      registerRunRevisionSubmission: submit => { submitRevision = submit; },
    }).then(value => ({ value }), error => ({ error }));
    return { controller, settled };
  };
  const leaves = () => kit.rows().map(({ index }) => ({ index, progress: openRowProgress(kit, index, runCrypto) }))
    .filter(({ progress }) => progress.invocationPath.blockId === 'launch');
  let active = start();
  const cancel = async () => {
    await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
      .resolves.toMatchObject({ intent: 'cancel_requested' });
    active.controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    await expect(active.settled).resolves.toMatchObject({ value: { state: 'cancelled' } });
    expect(kit.run()).toMatchObject({ state: 'cancelled' });
    expect(observers.at(-1)?.aborted).toBe(true);
    expect(dispatches.size).toBe(0);
  };
  try {
    if (homeAlreadyHasRoom) {
      await expect(active.settled).resolves.toMatchObject({ value: { state: 'succeeded' } });
      expect(attemptTimes).toHaveLength(3);
      // A warm Home has returned immediately twice. The second rejection must
      // still yield a Home retry interval before another receiver start.
      expect(attemptTimes[2]! - attemptTimes[1]!).toBeGreaterThan(250);
      expect(dispatches.size).toBe(1);
      expect(new Set(startKeys).size).toBe(1);
      return;
    }
    if (refusal) {
      const terminal = await active.settled;
      expect(leaves()[0]?.progress.reason).toMatchObject({ code: refusal.code });
      expect(terminal).toMatchObject({ value: { state: receiverRefuses ? 'failed' : 'interrupted' } });
      expect(observers).toHaveLength(1);
      expect(batches).toHaveLength(1);
      expect(startKeys).toHaveLength(receiverRefuses ? 1 : 0);
      expect(dispatches.size).toBe(0);
      return;
    }
    await Promise.race([
      vi.waitFor(() => {
        expect(observers).toHaveLength(cutWait ? 3 : chosenWaitCut || homeShutdown ? 2 : 1);
        expect(leaves().filter(({ index }) => index.lifecycle === 'waiting_for_capacity')).toHaveLength(editWaiting ? 1 : count);
      }, { timeout: 6000 }),
      active.settled.then(outcome => {
        throw new Error(`Workflow settled before the capacity wait: ${JSON.stringify({
          outcome, reasons: leaves().map(({ progress }) => progress.reason),
        })}`);
      }),
    ]);
    expect(leaves().every(({ progress }) => progress.poolCapacityWait?.poolId === poolId)).toBe(true);
    expect(batches.map(keys => keys.length)).toEqual([editWaiting ? 1 : count]);
    if (chosenWaitCut || homeShutdown) expect(startKeys).toHaveLength(receiverRefuses ? 1 : 0);
    if (poolEmptied) {
      roomAvailable.resolve();
      await vi.waitFor(() => {
        expect(leaves()[0]?.progress.reason).toMatchObject({ code: 'no_available_machine' });
      });
      await expect(active.settled).resolves.toMatchObject({ value: { state: 'interrupted' } });
      expect(batches).toHaveLength(2);
      expect(dispatches.size).toBe(0);
      return;
    }
    expect(dispatches.size).toBe(0);
    if (stop && !startupFault) {
      await cancel();
      roomAvailable.resolve();
      expect(batches).toHaveLength(1);
      return;
    }
    if (editWaiting) {
      expect(submitRevision).toBeDefined();
      const requestId = 'edit-awaiting-room';
      const id = workflowRunRevisionRecordIdV1(runId, requester, requestId);
      const edited = { ...launch, document: { ...launch.document, text: 'edited-settings' } };
      const loop = definition.blocks[0]!;
      if (loop.kind !== 'loop') throw new Error('missing_fixture_loop');
      const revised = { ...definition, blocks: [{ ...loop, body: [edited] }] };
      const settings = readWorkflowRunStepSettingsV1(edited, launch);
      if (!settings) throw new Error('missing_fixture_edit');
      await expect(submitRevision!({ runId, editedAtMs: 42, editorAccountId: requester, requestId, revisionRecord: {
        id, revision: 1, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
          mode: 'plain', randomBytes, binding: { v: 1, purpose: 'run_revision', accountId: requester, runId, recordId: id, revision: 1 },
          revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision: 0, definition: revised }),
            settings: [settings], materializedLeaves: [] },
        })),
      } })).resolves.toEqual({ kind: 'accepted', revision: 1 });
    }
    if (restart) {
      const firstWaits = leaves().map(({ index, progress }) => ({ id: index.id, wait: progress.poolCapacityWait }));
      active.controller.abort(new WorkflowRuntimeInterruption());
      await active.settled;
      expect(observers[0]?.aborted).toBe(true);
      active = start();
      await Promise.race([
        vi.waitFor(() => expect(observers).toHaveLength(2)),
        active.settled.then(outcome => { throw new Error(`Reclaimed Workflow settled before room: ${JSON.stringify(outcome)}`); }),
      ]);
      expect(batches).toHaveLength(1);
      if (starter) {
        expect(leaves().map(({ index, progress }) => ({ id: index.id, wait: progress.poolCapacityWait }))).toEqual(firstWaits);
        expect(dispatches.size).toBe(0);
        expect(startKeys).toEqual([]);
      }
    }
    room = true;
    workerFull = false;
    roomAvailable.resolve();
    if (startupFault === 'reply lost before discovery') {
      await expect(active.settled).resolves.toMatchObject({ value: { state: 'outcome_uncertain' } });
      expect(leaves()[0]?.index.lifecycle).toBe('outcome_uncertain');
      expect(observers).toHaveLength(1);
      expect(startKeys).toHaveLength(1);
      expect(deliveryAttempts).toBe(1);
      expect(dispatches.size).toBe(0);
      return;
    }
    if (shutdownOutcomeUnproven) {
      await expect(active.settled).resolves.toMatchObject({ value: { state: 'failed' } });
      expect(leaves()[0]?.progress.reason).toMatchObject({ code: 'daemon_shutting_down' });
      expect(observers).toHaveLength(1);
      expect(startKeys).toHaveLength(1);
      expect(dispatches.size).toBe(0);
      return;
    }
    if (startupFault && !receiverAlreadyBack) {
      await Promise.race([
        vi.waitFor(() => {
          expect(observers).toHaveLength(startupFault === 'Home offline' || loseReceiverWaitReply ? 3 : 2);
          expect(leaves()[0]?.index.lifecycle).toBe('waiting_for_capacity');
        }, { timeout: 6000 }),
        active.settled.then(outcome => {
          throw new Error(`Workflow settled before the receiver recovered: ${JSON.stringify({
            outcome, reason: leaves()[0]?.progress.reason,
          })}`);
        }),
      ]);
      expect(dispatches.size).toBe(0);
      expect(startKeys).toHaveLength(startupFault === 'target preparation offline' ? 0 : 1);
      if (workerShuttingDown) {
        expect(leaves()[0]?.progress).toMatchObject({
          poolCapacityWait: capacityWait,
          workspace: { descriptor: { machineId: receiver }, sessionCreationKey: startKeys[0], poolWorkerStart },
        });
      }
      if (stop) {
        await cancel();
        receiverRecovered.resolve();
        expect(startKeys).toHaveLength(1);
        expect(deliveryAttempts).toBe(workerShuttingDown ? 0 : 1);
        return;
      }
      receiverRecovered.resolve();
    }
    await expect(active.settled).resolves.toMatchObject({ value: { state: 'succeeded' } });
    if (receiverAlreadyBack) expect(observers).toHaveLength(2);
    if (startupFault) {
      const key = readWorkflowStepSessionCreationKey(runId, leaves()[0]!.index.id);
      expect(startKeys).toEqual(startupFault === 'target preparation offline' ? [key] : [key, key]);
      expect(deliveryAttempts).toBe(startupFault === 'worker offline' ? 1 : 0);
    }
    expect(batches.map(keys => keys.length)).toEqual(editWaiting ? [1, 1, 1] : receiverRefuses || localRefusal ? [count] : [count, count]);
    expect(dispatches.size).toBe(count);
    if (starter) expect(startKeys).toHaveLength(1);
    if (receiverRefuses || localRefusal) expect(startKeys.toSorted()).toEqual(leaves().flatMap(({ index }) => {
      const key = `workflow:${runId}:${index.id}`;
      return [key, key];
    }).sort());
    if (editWaiting) expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(['old-settings', 'edited-settings']);
    expect(leaves()).toHaveLength(count);
    for (const { index, progress } of leaves()) {
      expect(index.lifecycle).toBe('completed');
      expect(progress.poolCapacityWait).toBeUndefined();
      expect(progress.execution).toMatchObject({ sessionId: dispatches.get(index.id) });
    }
  } finally {
    active.controller.abort(new WorkflowRuntimeInterruption());
    await active.settled;
  }
});

async function startWorkflowWithSelectedFreshSession(input: Readonly<{
  mode: 'plain' | 'e2ee';
  lead: string;
  leadOwner: string;
  placement: 'participant' | 'pool';
  principal?: 'agent' | 'api';
  offline?: true;
}>) {
  const requester = 'workflow-requester';
  const receiver = 'requesters-worker';
  const poolId = 'c7979cce-b129-49a7-878c-3a4b0765c230';
  const runId = randomUUID();
  const startedSessionId = `session-${runId}`;
  const directory = await projectDirectory();
  const { encryption, prepare: prepareRunKey, accountSecret } = await createDirectRunKeyFixture(input.mode, 1, requester);
  const { runCrypto, keyCensus } = await prepareRunKey(runId, 3);
  const credentials: StoredCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: requester })).toString('base64url')}.signature`,
    encryption: input.mode === 'e2ee' ? { type: 'legacy', secret: accountSecret } : null };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null }, blocks: [step('launch')] };
  const launch = projectDiscussionModelParticipantLaunchV1({ agentTarget,
    executionTarget: { serverId: 'stable-home', machineId: receiver }, directory: { kind: 'path', path: directory } });
  const acceptedAuthorization: WorkflowAcceptedAuthorizationV1 = input.principal === 'agent'
    ? { ...authorization, principal: { kind: 'session', sessionId },
      machineDriveReach: { kind: 'machines', machineIds: [input.lead, 'agent-approved-alternate'] },
      machineDriveReachCallerMachineId: input.lead }
    : input.principal === 'api'
      ? { ...authorization, principal: { kind: 'api', accountId: requester, principalId: requester, credentialId: 'api-token' },
        externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'accepted-api-root', binding: {
          serverIdentityId: 'stable-home', accountId: requester, principalId: requester, credentialId: 'api-token',
          grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: input.leadOwner, machineId: input.lead,
          installationId: `${input.lead}-installation`, actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
          requestId: 'accepted-api-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: input.lead },
        } }) }
      : authorization;
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, machineId: input.lead, accountId: requester, runCrypto,
    authorization: acceptedAuthorization,
    ...(input.placement === 'pool' ? { definition, newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId } }
      : { definition: { ...definition,
        inputs: [{ name: 'chosen', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } }],
        blocks: [step('launch', { execution: { participant: { kind: 'input', name: 'chosen' } } })],
      }, inputs: { chosen: { kind: 'model', launch } } }),
  });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId: input.lead, accountId: requester,
    origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
  const destinationReads: string[] = [];
  const poolRequests: unknown[] = [];
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    const target = new URL(String(url)).pathname.match(/^\/v1\/machines\/([^/]+)$/)?.[1];
    if (!target) return await readSessionReadiness(String(url));
    destinationReads.push(target);
    expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    const custodian = target === input.lead ? input.leadOwner : requester;
    return { status: 200, data: { machine: { id: target, kind: 'persistent', active: true, managedMachineRef: null,
      revokedAt: null, replacedByMachineId: null, access: { role: custodian === requester ? 'manage' : 'use',
        accessState: 'ready', resourceMode: 'plain', custodian: { accountId: custodian, displayName: 'Machine owner' } },
    } } };
  });
  vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
    const automatic = String(url).endsWith('/v1/machines/pools/workflow-placement');
    if (!automatic && !String(url).endsWith('/v1/machines/pools/resolve')) return await writeSessionReadiness(String(url), body);
    poolRequests.push(body);
    expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    // The worker has higher priority than the lead. Home intersects the
    // admitted Machines with this Pool's candidates before choosing.
    const allowed: unknown = body?.allowedMachineIds;
    const selected = Array.isArray(allowed) ? [receiver, input.lead].find(id => allowed.includes(id)) : receiver;
    const result = selected
      ? { kind: 'resolved', poolId, machineId: selected, priorityTier: selected === receiver ? 0 : 1 }
      : { kind: 'unavailable', poolId, reason: 'no_available_machine' };
    return { status: 200, data: automatic ? { kind: 'selected', results: [result] } : result };
  });
  const prepareTarget = vi.fn(async () => ({ ok: true as const, preparedTarget: { ok: true as const, directory,
    directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null } }));
  const openStartedSession = (machineId: string) => {
    const metadata = { machineId, path: directory, claudeSessionId: 'native-session',
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } };
    freshSessionRecords.set(startedSessionId, createSessionRecordFixture({ id: startedSessionId, active: true, machineId,
      encryptionMode: input.mode, metadata: input.mode === 'e2ee' ? encodeBase64(encryptLegacy(metadata, accountSecret)) : JSON.stringify(metadata),
      origin: { kind: 'run_step', runId }, workDepth: 1 }));
    return startedSessionId;
  };
  const remote = vi.fn<NonNullable<Parameters<typeof workflowDaemonProcess>[0]['remoteSessionStartup']>>(async request => {
    const progress = openRowProgress(kit, rowFor(kit, 'launch', runCrypto)!, runCrypto);
    expect(progress.workspace).toMatchObject({ descriptor: { machineId: receiver, directory }, sessionCreationKey: request.input.creationKey });
    if (input.offline) return await createWorkflowRemoteSessionStartup({
      accountId: requester,
      dispatch: async () => ({ ok: false, errorCode: 'machine_offline', effectAttempted: false }),
      observe: async () => { throw new Error('unexpected_start_observation'); },
      discover: async () => { throw new Error('unexpected_start_discovery'); },
    })(request);
    return openStartedSession(request.input.executionTarget.machineId);
  });
  const local = vi.fn<WorkflowSessionStartup>(async () => ({ sessionId: openStartedSession(input.lead) }));
  const sessionInput = sessionInputBoundary({}, { sessionId: startedSessionId });
  const coordinate = workflowDaemonProcess({ storage: kit, directory, machineId: input.lead, accountId: requester, credentials, encryption,
    sessionInput, sessionStartup: local, remoteSessionStartup: remote, prepareFreshSessionTarget: prepareTarget });
  const outcome = await coordinate(toWorkflowClaimForCoordination({ protocol: 'v3', automation: null, accountCurrentness: encryption.witness,
    run: { id: runId, automationId: null, attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision,
      origin: { kind: 'direct' }, triggerId: null, workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
      machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ actorAccountId: requester, custodianAccountId: input.leadOwner,
        machineId: input.lead, installationId: `${input.lead}-installation`, role: input.leadOwner === requester ? 'manage' : 'use',
        encryptionMode: 'plain' }),
    } }));
  return { outcome, runId, receiver, poolId, destinationReads, poolRequests, prepareTarget, remote, local,
    startedSessionId, sessionInput, progress: openRowProgress(kit, rowFor(kit, 'launch', runCrypto)!, runCrypto) };
}

function expectFreshSessionPlacementRefusal(refused: Awaited<ReturnType<typeof startWorkflowWithSelectedFreshSession>>, code: string) {
  expect(refused.progress.reason).toMatchObject({ code });
  expect(refused.outcome.state).toMatch(/^(failed|interrupted)$/);
  expect(refused.progress.workspace).toBeUndefined();
  expect(refused.progress.execution).toBeUndefined();
  expect(refused.destinationReads).not.toContain(refused.receiver);
  expect(refused.poolRequests).toEqual([]);
  expect(refused.prepareTarget).not.toHaveBeenCalled();
  expect(refused.local).not.toHaveBeenCalled();
  expect(refused.remote).not.toHaveBeenCalled();
  expect(refused.sessionInput.enqueue).not.toHaveBeenCalled();
}

it('refuses an encrypted remote Session on a shared lead before touching the destination, then starts a fresh Run from an own lead', async () => {
  const refused = await startWorkflowWithSelectedFreshSession({ mode: 'e2ee', placement: 'participant',
    lead: 'shared-lead', leadOwner: accountId });
  expectFreshSessionPlacementRefusal(refused, 'workflow_encrypted_remote_session_requires_own_lead');

  const fresh = await startWorkflowWithSelectedFreshSession({ mode: 'e2ee', placement: 'participant',
    lead: 'requesters-lead', leadOwner: 'workflow-requester' });
  expect(fresh.outcome).toMatchObject({ state: 'succeeded' });
  expect(fresh.runId).not.toBe(refused.runId);
  expect(fresh.remote).toHaveBeenCalledOnce();
  expect(fresh.sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: fresh.startedSessionId, targetMachineId: fresh.receiver }));
});

it('constrains an encrypted automatic Pool to the shared Run lead when the lead is eligible', async () => {
  const lead = 'shared-lead';
  const started = await startWorkflowWithSelectedFreshSession({ mode: 'e2ee', placement: 'pool', lead, leadOwner: accountId });
  expect(started.poolRequests).toEqual([expect.objectContaining({ purpose: 'workflow', poolId: started.poolId, allowedMachineIds: [lead] })]);
  expect(started.outcome).toMatchObject({ state: 'succeeded' });
  expect(started.destinationReads).not.toContain(started.receiver);
  expect(started.prepareTarget).not.toHaveBeenCalled();
  expect(started.remote).not.toHaveBeenCalled();
  expect(started.local).toHaveBeenCalledOnce();
  expect(started.sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: started.startedSessionId, targetMachineId: lead }));
});

it('keeps the offline refusal for a named computer', async () => {
  const refused = await startWorkflowWithSelectedFreshSession({ mode: 'plain', placement: 'participant',
    lead: 'requesters-lead', leadOwner: 'workflow-requester', offline: true });
  expect(refused.outcome).toMatchObject({ state: 'interrupted', reason: 'machine_offline' });
  expect(refused.progress.reason).toMatchObject({ code: 'machine_offline' });
  expect(refused.remote).toHaveBeenCalledOnce();
  expect(refused.poolRequests).toEqual([]);
  expect(refused.sessionInput.enqueue).not.toHaveBeenCalled();
});

it('still starts a remote Session owned by the Plain Run requester from a shared lead', async () => {
  const started = await startWorkflowWithSelectedFreshSession({ mode: 'plain', placement: 'participant',
    lead: 'shared-lead', leadOwner: accountId });
  expect(started.outcome).toMatchObject({ state: 'succeeded' });
  expect(started.remote).toHaveBeenCalledOnce();
  expect(started.sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: started.startedSessionId, targetMachineId: started.receiver }));
});

it.each([
  { principal: 'agent', code: 'machine_reach_denied' },
  { principal: 'api', code: 'workflow_api_token_remote_session_requires_lead' },
] as const)('refuses remote fresh Session placement outside the admitted $principal reach before touching the destination', async ({ principal, code }) => {
  const refused = await startWorkflowWithSelectedFreshSession({ mode: 'plain', placement: 'participant',
    lead: 'shared-lead', leadOwner: accountId, principal });
  expectFreshSessionPlacementRefusal(refused, code);
});

it.each(['agent', 'api'] as const)('constrains fresh Session placement to Machines admitted for the %s requester', async principal => {
  const lead = 'shared-lead';
  const started = await startWorkflowWithSelectedFreshSession({ mode: 'plain', placement: 'pool', lead, leadOwner: accountId, principal });
  const allowedMachineIds = principal === 'agent' ? [lead, 'agent-approved-alternate'] : [lead];
  expect(started.poolRequests).toEqual([expect.objectContaining({
    poolId: started.poolId, ...(principal === 'api' ? { operation: 'select' } : { purpose: 'workflow' }),
  })]);
  expect(started.poolRequests[0]).toHaveProperty('allowedMachineIds', expect.arrayContaining(allowedMachineIds));
  expect(started.poolRequests[0]).toHaveProperty('allowedMachineIds.length', allowedMachineIds.length);
  expect(started.outcome).toMatchObject({ state: 'succeeded' });
  expect(started.destinationReads).not.toContain(started.receiver);
  expect(started.prepareTarget).not.toHaveBeenCalled();
  expect(started.remote).not.toHaveBeenCalled();
  expect(started.local).toHaveBeenCalledOnce();
  expect(started.sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: started.startedSessionId, targetMachineId: lead }));
});

it.each(['fresh', 'retained', 'rejoined', 'lost-claim', 'lost-correspondence-reply', 'terminal-write-lost', 'terminal-expired', 'parent-write-lost', 'miswired', 'requester-home', 'requester-home-reconstructed', 'permanent-refusal', 'missing-requester-profile',
  ...(process.platform === 'win32' ? [] : ['ssh-missing-curl', 'ssh-missing-curl-recovered', 'ssh-wrong-location'] as const),
] as const)('settles a proven cold startup failure through its original operation (%s)', async mode => {
  const ssh = mode === 'ssh-missing-curl' || mode === 'ssh-missing-curl-recovered' || mode === 'ssh-wrong-location';
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414143';
  const transientHome = mode === 'requester-home' || mode === 'requester-home-reconstructed';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
    agentTarget: ssh ? { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } } : agentTarget,
    connectedServices: null },
    blocks: transientHome ? [step('launch')] : [step('launch'), step('must-not-admit')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const scope = { accountId, machineId };
  let nextOperation = 0;
  const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId,
    generateOperationId: () => ++nextOperation === 1 ? 'failed-start' : 'replacement-start' });
  const refusalMessage = ssh
    ? `This Agent CLI cannot run in a linux-x64 target: ${mode === 'ssh-wrong-location'
      ? 'its install recipe did not install the CLI where the Agent declares it'
      : 'its install recipe needs a command the target does not have'}`
    : mode === 'missing-requester-profile'
    ? 'Select a Connected Account profile in your own Account, then edit the Workflow to use it and start a new Run.'
    : mode === 'permanent-refusal'
    ? 'Connected services resolution failed: ConnectedServiceSpawnNoEligibleMemberError(no_eligible_member): Connected-service account group has no eligible member'
    : 'Request failed with status code 409';
  const refuse = () => { throw Object.assign(new Error(refusalMessage), {
    code: 'ERR_BAD_REQUEST', response: { status: 409, data: { error: 'currentness_conflict' } },
  }); };
  const creationKey = `workflow:${runId}:`;
  let rejoined = false;
  let expired = false;
  let launches = 0;
  let recoveryRequested = false;
  let successfulStarts = 0;
  const typedRefusal = transientHome || mode === 'permanent-refusal' || mode === 'missing-requester-profile' || ssh;
  const expectedCode = ssh ? 'agent_cli_target_unavailable' : transientHome ? 'project_requester_home_unavailable'
    : mode === 'missing-requester-profile' ? 'connected_service_auth_group_authority_active_profile_missing'
    : mode === 'permanent-refusal' ? 'SPAWN_VALIDATION_FAILED' : 'ERR_BAD_REQUEST';
  const expectedState = transientHome ? 'interrupted' : 'failed';
  // Native launch is the substituted boundary; the operation producer, strict
  // operation reader, Session adapter and parent coordinator remain real.
  const handler = createMachineSessionSpawnRpcHandler({ handlers: {
    stopSession: async () => { throw new Error('Failed pre-launch startup has no runner to retire'); },
    spawnSession: async options => {
    launches++;
    if (recoveryRequested) {
      successfulStarts++;
      if (!options.sessionCreationTag) throw new Error('missing_replacement_birth_identity');
      freshSessionCreationTags.set(options.sessionCreationTag, sessionId);
      freshSessionRecords.set(sessionId, createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', machineId,
        metadata: JSON.stringify(buildCommittedLaunchMetadata({ options, directory, accountSettings: {} })) }));
      return { type: 'success', sessionId, sessionCreationOutcome: { disposition: 'created',
        organizationPlacement: { folderId: null, tagIds: [] } } };
    }
    if (ssh) {
      try {
        await deliverMuseToSshGuest(mode === 'ssh-wrong-location' ? 'wrong-location' : 'missing');
      } catch (error) {
        const refusal = projectSessionTargetLaunchFailure(error);
        expect(refusal).toMatchObject({ errorDetail: { kind: 'launch_error', code: expectedCode, message: refusalMessage,
          failureCause: { actionCause: { phase: 'session.target.prepare', errorCode: expectedCode } } } });
        return refusal;
      }
      throw new Error('The guest recipe unexpectedly installed Muse');
    }
    // Both the observed loaded producer and the current producer carry the
    // same typed Home refusal, despite their different generic outer codes.
    if (typedRefusal) return { type: 'error', errorCode: mode === 'requester-home' || !transientHome
      ? 'SPAWN_VALIDATION_FAILED' : 'DAEMON_RPC_UNAVAILABLE',
      errorMessage: refusalMessage, ...(transientHome ? { errorDetail: { kind: 'requester_home_unavailable' } }
        : mode === 'missing-requester-profile' ? { errorDetail: { kind: 'launch_error', code: expectedCode, message: refusalMessage } } : {}) };
    return refuse();
  } }, awaitAgentSessionOpen: async () => {
    if (!recoveryRequested) throw new Error('No child was created');
    return { status: 'opened', request: { kind: 'create', sessionId, cwd: directory } };
  } });
  const sessionStartup: WorkflowSessionStartup = async input => {
    const host = {
      serverId: 'server-1', machineId, observeExecution: async request => {
        expect(request.actionRequestId?.startsWith(creationKey)).toBe(true);
        if (mode === 'rejoined' && !rejoined) {
          rejoined = true;
          await operations.observeExecution({ ...request, execute: async () => refuse() }).catch(() => undefined);
        }
        return operations.observeExecution(request);
      }, rpcContext: {},
      transport: operation => ({ spawn: (request, options) => handler(request, { ...options, localActionContext: operation }),
        resolveSpawnSessionByNonce: async () => { throw new Error('must_not_replace_startup'); } }),
      observeOperation: async (target, options) => expired ? { kind: 'not_found' } : operations.handlers.getV2({
        operationId: mode === 'miswired' ? 'foreign-operation' : target.operationId,
        ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
      }, options.signal ? { signal: options.signal } : undefined),
      cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure: async () => {},
    } satisfies Parameters<typeof runObservedWorkflowSessionStartup>[1];
    if (mode === 'retained') {
      await expect(runObservedWorkflowSessionStartup({ ...input, onObservation: undefined }, host))
        .rejects.toMatchObject({ code: expectedCode });
      return runObservedWorkflowSessionStartup({ ...input,
        retainedOperation: { key: 'startup', serverId: 'server-1', machineId, operationId: 'failed-start' },
      }, host);
    }
    return runObservedWorkflowSessionStartup(input, host);
  };
  const sessionInput = sessionInputBoundary();
  const interrupted = new AbortController();
  let rejectCorrespondence = mode === 'lost-claim' || mode === 'lost-correspondence-reply';
  let rejectTerminalWrite = mode === 'terminal-write-lost' || mode === 'terminal-expired' || mode === 'ssh-missing-curl-recovered';
  let rejectParentSettlement = mode === 'parent-write-lost' || mode === 'requester-home-reconstructed';
  const coordinate = workflowDaemonProcess({ storage: { ...kit, execute: async (operation, options) => {
    if (rejectParentSettlement && operation.operation === 'transition' && operation.state === expectedState) {
      rejectParentSettlement = false;
      throw Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable' });
    }
    if (rejectTerminalWrite && operation.operation === 'invocations.fact' && operation.lifecycle === 'failed'
      && operation.invocationId === rowFor(kit, 'launch')?.id) {
      rejectTerminalWrite = false;
      throw Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable' });
    }
    if (rejectCorrespondence && operation.operation === 'invocations.fact' && operation.lifecycle === 'running'
      && operation.invocationId === rowFor(kit, 'launch')?.id) {
      rejectCorrespondence = false;
      if (mode === 'lost-correspondence-reply') await kit.execute(operation, options);
      interrupted.abort(new WorkflowRuntimeInterruption());
      return refuse();
    }
    return kit.execute(operation, options);
  } }, sessionInput, directory, sessionStartup });
  if (mode === 'parent-write-lost' || mode === 'requester-home-reconstructed') {
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
      acceptedEnvelope })).rejects.toThrow('storage_unavailable');
    expect(rowFor(kit, 'launch')?.lifecycle).toBe('failed');
    expect(kit.run().workflowCustodyState).toBe('pending');
  }
  if (mode === 'terminal-write-lost' || mode === 'terminal-expired' || mode === 'ssh-missing-curl-recovered') {
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
      acceptedEnvelope })).rejects.toThrow('storage_unavailable');
    expect(rowFor(kit, 'launch')?.lifecycle).toBe('running');
    expired = mode === 'terminal-expired';
  }
  if (mode === 'lost-claim' || mode === 'lost-correspondence-reply') {
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
      acceptedEnvelope, signal: interrupted.signal })).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    expect(rowFor(kit, 'launch')?.lifecycle).toBe(mode === 'lost-claim' ? 'pending' : 'running');
    const execution = openRowProgress(kit, rowFor(kit, 'launch')!).execution;
    if (mode === 'lost-claim') expect(execution).toBeUndefined();
    else expect(execution).toMatchObject({ kind: 'action', actionId: 'session.spawn_new', output: { operation: { state: 'running' } } });
    expect(await operations.handlers.getV2({ operationId: 'failed-start', waitForTerminal: true })).toMatchObject({ kind: 'found', operation: {
      state: 'failed', error: { errorCode: 'ERR_BAD_REQUEST', error: refusalMessage },
    } });
  }
  const coordinating = coordinate({
    runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope });
  if (mode === 'miswired') await expect(coordinating).rejects.toThrow('workflow_invocation_fact_conflict');
  else {
    await expect(coordinating).resolves.toMatchObject({ state: expectedState, reason: expectedCode });
    expect(kit.run()).toMatchObject({ state: expectedState, workflowCustodyState: transientHome ? 'pending' : 'settled' });
    const leaf = rowFor(kit, 'launch')!;
    expect(leaf.lifecycle).toBe('failed');
    const progress = openRowProgress(kit, leaf);
    expect(progress).toMatchObject({ reason: { code: expectedCode }, execution: {
      kind: 'action', actionId: 'session.spawn_new', awaitedOperations: [{ operationId: 'failed-start', machineId }],
      output: { operation: { state: 'failed', ...(mode === 'missing-requester-profile' || transientHome || ssh
        ? { error: { errorCode: 'spawn_failed' }, result: { type: 'error', code: 'spawn_failed',
          launchError: { code: expectedCode } } }
        : { error: { errorCode: expectedCode } }) } },
    } });
    if (ssh) {
      expect(operations.store.get(scope, 'failed-start')).toMatchObject({
        result: { launchError: { code: expectedCode, message: refusalMessage } },
      });
      expect(progress.reason).toMatchObject({ code: expectedCode, message: refusalMessage,
        failureCause: { phase: 'session.target.prepare', errorCode: expectedCode } });
    }
    if (typedRefusal) {
      // A new process-local owner has no record of the retired operation. The
      // sealed original correspondence, not another native attempt, survives.
      const recoveryOperations = mode === 'requester-home-reconstructed'
        ? createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId }) : operations;
      const readEvidence = (currentProgress: typeof progress,
        getOperation: NonNullable<Parameters<typeof observeWorkflowInvocationRecoveryEvidence>[0]['getOperation']>
          = target => recoveryOperations.handlers.getV2({ operationId: target.operationId }),
      ) => observeWorkflowInvocationRecoveryEvidence({
        runId, credentials: { token: 'token', encryption: null }, machineId, progress: currentProgress,
        getOperation,
        getRun: async () => { throw new Error('startup_has_no_execution_run'); },
      });
      if (mode === 'requester-home-reconstructed') {
        await expect(recoveryOperations.handlers.getV2({ operationId: 'failed-start' })).resolves.toMatchObject({ kind: 'not_found' });
        const execution = progress.execution;
        if (execution?.kind !== 'action' || !isWorkflowJsonObject(execution.output)
          || !isWorkflowJsonObject(execution.output.operation)) throw new Error('missing_retained_startup');
        const unknown = { activity: 'unknown', canReattach: false, canContinueConversation: false };
        await expect(readEvidence({ ...progress, execution: { ...execution, output: { ...execution.output,
          operation: { ...execution.output.operation, requestId: 'foreign-startup' },
        } } })).resolves.toEqual(unknown);
        await expect(readEvidence(progress, async () => ({ kind: 'unavailable' }))).resolves.toEqual(unknown);
        await expect(readEvidence(progress, async () => { throw new Error('operation_transport_unavailable'); }))
          .resolves.toEqual(unknown);
        // A fresh live native observation always takes precedence over the
        // retained terminal projection, even when its revision has advanced.
        const { error: _terminalError, result: _terminalResult, settledAt: _settledAt, ...liveOperation } = execution.output.operation;
        await expect(readEvidence(progress, async () => ({ kind: 'found', operation: {
          ...liveOperation, state: 'running', revision: 99,
        } }))).resolves.toEqual({ activity: 'active', canReattach: true, canContinueConversation: false });
      }
      await expect(readEvidence(progress)).resolves.toEqual({ activity: 'not_active', canReattach: true,
        canContinueConversation: false });
      const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
        definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
        observeRecovery: ({ progress: currentProgress }) => readEvidence(currentProgress) });
      const recoveryContext = { surface: 'cli' as const, authority: 'account_automation' as const,
        callerPermissionMode: 'safe-yolo' as const };
      const available = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
        actionId: 'workflow.run.invocations.get', input: { runId, invocationId: leaf.id }, context: recoveryContext }));
      expect(available).toMatchObject({ invocation: { recoveryAvailability: {
          retry: transientHome ? { kind: 'available' } : { kind: 'unavailable', reason: 'run_not_interrupted' },
          continueFreshAgent: transientHome ? { kind: 'available' } : { kind: 'unavailable', reason: 'run_not_interrupted' },
        } } });
      // The exact native observation remains usable after its process-local
      // operation is gone; reading recovery must never launch another child.
      const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId,
        actionExecutor: { execute: async () => { throw new Error('must_not_replace_failed_startup'); } },
        nativeActionOperations: { get: async () => ({ kind: 'not_found' }),
          wait: async () => { throw new Error('terminal_startup_must_not_wait'); },
          cancel: async () => { throw new Error('terminal_startup_has_no_runner'); } } });
      await expect(observe({ progress, index: leaf, run: kit.run(), observationOnly: true,
        terminalParent: !transientHome, cancellationRequested: false }))
        .resolves.toMatchObject({ kind: 'failed', code: expectedCode, ...(ssh ? { message: refusalMessage,
          failureCause: { phase: 'session.target.prepare', errorCode: expectedCode } } : {}) });
      expect(launches).toBe(1);
      expect(successfulStarts).toBe(0);
      expect(sessionInput.enqueue).not.toHaveBeenCalled();
      const revision = kit.run().revision;
      const retry = available.invocation.recoveryAvailability?.retry;
      if (!retry) throw new Error('missing_canonical_recovery_availability');
      const request = { runId, expectedRevision: revision, invocation: { recordId: leaf.id },
        causalInvocationIds: retry.kind === 'available' ? retry.causalInvocationIds : [leaf.id],
        conversation: 'fresh_agent' as const, input: { kind: 'original' as const } };
      if (transientHome) {
        const requested = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await owner.execute({
          actionId: 'workflow.run.invocations.retry', input: request, context: recoveryContext }));
        expect(requested).toMatchObject({ disposition: 'accepted', invocation: { attempt: '1', lifecycle: 'pending' } });
        expect(launches).toBe(1);
        expect(kit.run().state).toBe('queued');
        recoveryRequested = true;
        // Retry releases the old claim. Re-enter through the worker's real
        // claim decoder/executor, with only Home persistence represented here.
        vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
          if (!url.endsWith('/v3/automations/runs/claim')) return writeSessionReadiness(url, body);
          expect(body).toMatchObject({ machineId, scope: 'workflow' });
          expect(kit.run().state).toBe('queued');
          await kit.execute({ operation: 'transition', runId, parentAttempt: 1,
            expectedRevision: kit.run().revision, state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
          return { status: 200, data: AutomationV3WorkerClaimResponseSchema.parse({
            run: { id: runId, automationId: null, attempt: 1, leaseExpiresAt: Date.now() + 120_000,
              revision: kit.run().revision, recipeKind: 'workflow-v2', triggerRetired: false,
              origin: { kind: 'direct' }, triggerId: null,
              workflowAcceptedSnapshotEnvelope: kit.acceptedEnvelope()! },
            automation: null, accountCurrentness: currentness,
          }) };
        });
        const claimClient = createAutomationClaimClient({ token: 'token', createPublisherHeader: async () => null });
        const claimed = await claimClient.claimRun({ machineId, scope: 'workflow', leaseDurationMs: 120_000 });
        if (!claimed.run || claimed.automation !== null || !claimed.accountCurrentness) throw new Error('Missing recovery claim');
        await executeClaimedRun({ machineId, claimClient, claimed, heartbeatMs: 60_000, leaseDurationMs: 120_000,
          coordinateWorkflowRun: coordinate });
        expect(kit.run().state).toBe('succeeded');
        expect(kit.rowById(leaf.id)?.index.lifecycle).toBe('superseded');
        const replacement = kit.rowById(requested.invocation.id)!;
        expect(replacement.index).toMatchObject({ attempt: '1', lifecycle: 'completed' });
        expect(openRowProgress(kit, replacement.index)).toMatchObject({ previousAttemptRecordId: leaf.id });
        expect(openRowProgress(kit, kit.rowById(leaf.id)!.index)).toMatchObject({ execution: {
          output: { operation: { operationId: 'failed-start', state: 'failed', error: { errorCode: 'spawn_failed' },
            result: { type: 'error', code: 'spawn_failed', launchError: { code: expectedCode } } } },
        } });
        expect(successfulStarts).toBe(1);
      } else {
        await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', input: request, context: recoveryContext }))
          .rejects.toMatchObject({ code: 'ineligible_state' });
        expect(kit.run().revision).toBe(revision);
        expect(kit.rowById(leaf.id)?.index.lifecycle).toBe('failed');
      }
    }
  }
  if (transientHome) expect(sessionInput.enqueue).toHaveBeenCalledOnce();
  else expect(sessionInput.enqueue).not.toHaveBeenCalled();
  expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
  expect(launches).toBe(transientHome ? 2
    : typedRefusal || mode === 'fresh' || mode === 'retained' || mode === 'lost-correspondence-reply' || mode === 'terminal-write-lost' || mode === 'terminal-expired' || mode === 'parent-write-lost' ? 1 : 0);
});

it('retains the original cold Session setup operation in durable Workflow progress until native open', async () => {
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414142';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: [step('launch')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const scope = { accountId, machineId };
  const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId,
    generateOperationId: () => 'original-start', supportsCoreCancellation: () => true });
  const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(101), pid: 101, startedBy: 'daemon', happySessionId: 'setup-child',
    agentRuntimeDaemonServiceAuthorityFilePath: '/private/authority.json' };
  let launches = 0;
  // The native process is the sole substituted boundary. Startup ownership,
  // Project review, native-open observation and durable Workflow storage are real.
  const handler = createMachineSessionSpawnRpcHandler({ handlers: { spawnSession: async options => {
    launches++;
    if (options.sessionCreationTag) freshSessionCreationTags.set(options.sessionCreationTag, 'setup-child');
    freshSessionRecords.set('setup-child', createSessionRecordFixture({ id: 'setup-child', encryptionMode: 'plain',
      metadata: JSON.stringify(buildCommittedLaunchMetadata({ options, directory, accountSettings: {} })) }));
    const operation = options.projectSetupOperation;
    if (!operation?.operationReview) throw new Error('missing_original_startup_operation');
    operation.operationOwnerUpdate.update({ domainRef: { kind: 'projectCommand', purpose: 'setup',
      serverId: 'server-1', machineId, workspaceRefId: 'workspace', cwd: directory } });
    const review = { kind: 'pendingApproval' as const, code: 'project_setup_consent_required' as const,
      reviewedEffectDigest: 'setup', reviewedEffect: { commands: [] } };
    await operation.operationReview.waitForResume(review, {
      review: async decision => decision?.reviewedEffectDigest === 'setup' ? null : review,
    });
    tracked.agentRuntimeDaemonServiceSessionOpenAttestation = {
      request: { kind: 'create', sessionId: 'setup-child', cwd: directory }, providerSessionId: 'native',
    };
    authorizedConversations.set('setup-child', directory);
    return { type: 'success', sessionId: 'setup-child', sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
    } };
  }, stopSession: async () => { throw new Error('Setup success must not retire its runner'); }
  }, awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), getTrackedSessions: () => [tracked], ...input }) });
  let notifyHeld!: () => void;
  const heldReady = new Promise<void>(resolve => { notifyHeld = resolve; });
  const sessionStartup: WorkflowSessionStartup = input => runObservedWorkflowSessionStartup({ ...input,
    onObservation: async operation => {
      await input.onObservation?.(operation);
      if (operation.setupReview) notifyHeld();
    },
  }, {
    serverId: 'server-1', machineId, observeExecution: operations.observeExecution, rpcContext: {},
    transport: operation => ({ spawn: (request, options) => handler(request, { ...options, localActionContext: operation }),
      resolveSpawnSessionByNonce: async () => { throw new Error('must_not_replace_startup'); } }),
    observeOperation: async (target, options) => operations.handlers.getV2({ operationId: target.operationId,
      ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
      ...(options.includeSetupReview ? { includeSetupReview: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
    cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure: async () => {},
  });
  const sessionInput = sessionInputBoundary({}, { sessionId: 'setup-child' });
  const controller = new AbortController();
  const coordination = workflowDaemonProcess({ storage: kit, sessionInput, directory, sessionStartup })({
    runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope, signal: controller.signal });
  const settled = coordination.catch(error => error);
  try {
    await Promise.race([heldReady, coordination.then(result => {
      throw new Error(`Workflow settled before setup hold: ${JSON.stringify(result)}`);
    })]);
    const held = rowFor(kit, 'launch')!;
    expect(held.lifecycle).toBe('needs_attention');
    const progress = openRowProgress(kit, held);
    expect(progress).toMatchObject({ reason: { code: 'project_setup_consent_required' }, execution: {
      kind: 'action', actionId: 'session.spawn_new', awaitedOperations: [{ operationId: 'original-start', machineId }],
    } });
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(operations.store.list(scope).items).toHaveLength(1);
    await operations.runner.decideSetupReview(scope, 'original-start', { serverId: 'server-1', machineId,
      workspaceId: 'workspace', rootPath: directory }, 'setup', { reviewedEffectDigest: 'setup', skipForInvocation: false });
    await expect(coordination).resolves.toMatchObject({ state: 'succeeded' });
    expect(rowFor(kit, 'launch')).toMatchObject({ id: held.id, lifecycle: 'completed' });
    expect(sessionInput.enqueue).toHaveBeenCalledTimes(1);
    expect(launches).toBe(1);
  } finally { controller.abort(new WorkflowRuntimeInterruption()); operations.runner.cancel(scope, 'original-start'); await settled; }
});

it.each(['unavailable', 'missing-inventory', 'valid'] as const)(
  'settles cold Workflow startup from native mode admission (%s)', async mode => {
  const [{ createNativeAgentRuntimeSessionPlanFixture, createExternalContributionFixtures, createLease,
    createSessionHostServiceOwners, createNativeSessionClientTestPort }, { buildPluginSessionBindingInput },
    { PluginError }, { createAgentSessionRunnerFactoryBinding }, { AgentRuntimeDaemonServiceRequestV1Schema },
    { recordTrackedRunnerAgentSessionOpenAttestation }] = await Promise.all([
    import('@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit'),
    import('@/plugins/runtime/runtimeCore/plugin/sessionLaunch'), import('@happier-dev/plugin-sdk'),
    import('@/plugins/runtime/runner/agentSessionRunnerFactoryBinding'),
    import('@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol'),
    import('@/daemon/agentRuntime/runnerAgentSessionOpenAttestation'),
  ]);
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414143';
  const credentials = { token: 'token', encryption: null };
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: mode === 'valid' ? [step('launch')] : [step('launch'), step('must-not-admit')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const scope = { accountId, machineId };
  const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId,
    generateOperationId: () => 'native-mode-start', supportsCoreCancellation: () => true });
  const runner = { pid: 101, processStartTimeMs: 1000, processCommandHash: 'a'.repeat(64) };
  const binding = createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'acme.agent-plugin', pluginVersion: '1.0.0',
    agentId: 'acme-mode', localAgentId: 'acme-mode', sourceCustody: {
      kind: 'managed', immutableGenerationId: `sha256:${'1'.repeat(64)}`, installSource: 'localPath' },
    locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
    normalizedModulePath: '/immutable/acme/runtime.mjs', loadMode: 'immutable-js' });
  const tracked: TrackedSession = { ...runner, trackingKey: legacyPidSessionTrackingKey(runner.pid), startedBy: 'daemon', happySessionId: 'native-mode-child',
    runnerAgentSourceCustodyV1: binding.sourceCustody,
    agentRuntimeDaemonServiceAuthorityFilePath: '/private/authority.json' };
  const attestationPhases: string[] = [];
  const retiredSessions: string[] = [];
  const send = vi.fn(async () => ({ status: 'admitted' as const }));
  let finishOpen!: () => void;
  const nativeFinished = new Promise<void>(resolve => { finishOpen = resolve; });
  let openError: unknown;
  let startNative: (() => Promise<void>) | undefined;
  const transcripts: TranscriptMessageLookupResult[] = [];
  const admissions: Parameters<ApiMachineClient['enqueueSessionPendingByMachine']>[0][] = [];
  let openedRuntime: Awaited<ReturnType<NonNullable<Awaited<ReturnType<typeof createNativeAgentRuntimeSessionPlanFixture>>['config']['createSessionRuntime']>>> | undefined;
  const native = await createNativeAgentRuntimeSessionPlanFixture({ ...createExternalContributionFixtures('acme-mode'),
    lease: { ...createLease('acme-mode'), sourceCustody: binding.sourceCustody }, createSessionHostServiceOwners,
    sessionInput: buildPluginSessionBindingInput({ credentials, directory,
      backendTarget: { kind: 'backend', backendId: 'acme-mode' }, sessionModeId: mode === 'valid' ? 'build' : 'default' }),
    attestSessionOpen: async input => {
      // Exact private transport parser and daemon recorder; only the marker-file write is an OS boundary.
      const request = AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1,
        context: { token: 'a'.repeat(43), sessionId: tracked.happySessionId },
        operation: { kind: 'session.open.attest', requestId: 'native-mode-open', phase: input.phase,
          request: input.request, providerSessionId: input.providerSessionId } });
      if (request.operation.kind !== 'session.open.attest') throw new Error('wrong_attestation_operation');
      attestationPhases.push(request.operation.phase);
      const recorded = await recordTrackedRunnerAgentSessionOpenAttestation({ tracked, retainedAgent: binding,
        runner: { ...runner, snapshotIdentity: 'fixture-runner' },
        ...request.operation, updateMarker: async () => true, onRecorded: () => sessionChanges.notifyChanged() });
      if (!recorded) throw new Error('native_mode_attestation_refused');
    },
    runtime: { sessions: { open: async (_request, context) => {
      if (mode !== 'missing-inventory') context.session.services.modes.bind({
        read: () => ({ modes: [{ id: 'build', name: 'Build' }], currentModeId: 'build' }),
        subscribe: () => ({ dispose() {} }) });
      if (mode !== 'valid') throw new PluginError({ code: 'native_agent_session_mode_unavailable', retryable: false });
      return { send, watch: () => ({ dispose() {} }), dispose() {} };
    } } },
  });
  let launches = 0;
  const handler = createMachineSessionSpawnRpcHandler({ handlers: { spawnSession: async options => {
    launches++;
    if (options.sessionCreationTag) freshSessionCreationTags.set(options.sessionCreationTag, 'native-mode-child');
    freshSessionRecords.set('native-mode-child', createSessionRecordFixture({ id: 'native-mode-child', encryptionMode: 'plain', active: true,
      machineId, metadata: JSON.stringify({ ...buildCommittedLaunchMetadata({ options, directory, accountSettings: {} }), machineId }) }));
    authorizedConversations.set('native-mode-child', directory);
    // Physical launch/webhook and Stop are OS boundaries. Native admission,
    // attestation and the original startup operation remain composed.
    // This port substitutes the runner's process/Session transport, as in the native owner fixture.
    startNative = async () => {
      await native.config.createSessionRuntime({ directory, metadata: {}, machineId,
        session: createNativeSessionClientTestPort('native-mode-child'), transcriptSession: {}, messageBuffer: {}, mcpServers: {},
        permissionHandler: {}, getPermissionMode: () => 'default', setThinking() {}, memoryRecallGuidanceEnabled: false,
      } as never).then(value => { openedRuntime = value; }, error => {
        openError = error;
      });
      finishOpen();
    };
    // The real runner constructs and attests its native runtime during startup,
    // before the original spawn operation admits the first Workflow input.
    void startNative();
    return { type: 'success', sessionId: 'native-mode-child', sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
  }, stopSession: async sessionId => {
    retiredSessions.push(sessionId);
    tracked.childProcess = Object.assign(new (await import('node:child_process')).ChildProcess(), { exitCode: 0 });
    return { status: 'stopped' };
  } }, awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), getTrackedSessions: () => [tracked], ...input }) });
  const sessionStartup: WorkflowSessionStartup = input => runObservedWorkflowSessionStartup(input, {
    serverId: 'server-1', machineId, observeExecution: operations.observeExecution, rpcContext: {},
    transport: operation => ({ spawn: (request, options) => handler(request, { ...options, localActionContext: operation }),
      resolveSpawnSessionByNonce: async () => { throw new Error('must_not_replace_refused_startup'); } }),
    observeOperation: (target, options) => operations.handlers.getV2({ operationId: target.operationId,
      ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
      ...(options.includeSetupReview ? { includeSetupReview: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
    cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure: async () => {},
  });
  const enqueue = vi.fn(async (raw: Parameters<ApiMachineClient['enqueueSessionPendingByMachine']>[0]) => {
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse(raw);
    expect(request.sessionId).toBe('native-mode-child');
    if (!startNative) throw new Error('Native runner has not launched');
    admissions.push(raw);
    transcripts.push({ id: 'native-mode-input', seq: 1, localId: request.localId, sidechainId: null,
      createdAt: 1, updatedAt: 1, content: request.content });
    if (openError || !openedRuntime) throw new Error('Native startup has not admitted input');
    transcripts.push({ id: 'native-mode-reply', seq: 2, localId: null, sidechainId: null,
      createdAt: 2, updatedAt: 2, content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'launch completed' } } } });
    return { status: 'accepted' as const, localId: request.localId };
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (new URL(url).pathname.endsWith('/reply')) return await readSessionReadiness(url);
    if (url.includes('/messages/by-local-id/')) return { status: 200, data: { message: transcripts[0] } };
    if (url.endsWith('/turns')) {
      await nativeFinished;
      return { status: 200, data: buildSessionTurnsProjectionV1({ sessionId: 'native-mode-child', updatedAt: 2,
        turns: [{ turnId: 'native-mode-turn', status: openError ? 'failed' : 'completed', startedAt: 1, updatedAt: 2, terminalAt: 2,
          transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1,
            endSeqInclusive: openError ? 1 : 2, finalAssistantMessageSeq: openError ? null : 2 } }] }) };
    }
    if (url.includes('/messages?')) return { status: 200, data: { hasMore: false,
      messages: transcripts.filter(row => row.seq > Number(new URL(url).searchParams.get('afterSeq') ?? 0)) satisfies TranscriptRow[] } };
    return await readSessionReadiness(url);
  });
  const controller = new AbortController();
  const coordinate = workflowDaemonProcess({ storage: kit, machineAdmissionTransport: enqueue, directory, sessionStartup });
  const coordinating = coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
    acceptedEnvelope, signal: controller.signal });
  const settled = coordinating.catch(error => error);
  try {
    await Promise.race([nativeFinished, coordinating.then(value => {
      throw new Error(`Workflow settled before native open finished: ${JSON.stringify(value)}`);
    })]);
    await vi.waitFor(() => expect(operations.store.get(scope, 'native-mode-start')?.state)
      .toBe(mode === 'valid' ? 'succeeded' : 'failed'));
    if (mode === 'valid') await expect(coordinating).resolves.toMatchObject({ state: 'succeeded' });
    else {
      expect(openError).toMatchObject({ code: 'native_agent_session_mode_unavailable' });
      expect(operations.store.get(scope, 'native-mode-start')).toMatchObject({ state: 'failed',
        error: { errorCode: 'native_agent_session_mode_unavailable' } });
      await expect(coordinating).resolves.toMatchObject({ state: 'failed', reason: 'native_agent_session_mode_unavailable' });
      expect(kit.run()).toMatchObject({ state: 'failed' });
      expect(rowFor(kit, 'launch')).toMatchObject({ lifecycle: 'failed' });
      expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
      expect(attestationPhases).toEqual(['prepare', 'refused']);
      expect(retiredSessions).toEqual(['native-mode-child']);
      expect(openRowProgress(kit, rowFor(kit, 'launch')!)).toMatchObject({
        execution: { kind: 'action', actionId: 'session.spawn_new',
          awaitedOperations: [{ operationId: 'native-mode-start', machineId }],
          output: { operation: { state: 'failed', error: { errorCode: 'native_agent_session_mode_unavailable' } } } },
        reason: { code: 'native_agent_session_mode_unavailable' },
      });
      await expect(coordinate({ runId, attempt: 0, expectedRevision: kit.run().revision,
        accountCurrentness: currentness, acceptedEnvelope })).resolves.toMatchObject({ state: 'failed' });
    }
    expect(launches).toBe(1);
    expect(admissions).toHaveLength(mode === 'valid' ? 1 : 0);
    expect(retiredSessions).toEqual(mode === 'valid' ? [] : ['native-mode-child']);
    expect(tracked.childProcess?.exitCode).toBe(mode === 'valid' ? undefined : 0);
    expect(send).not.toHaveBeenCalled();
  } finally {
    controller.abort(new WorkflowRuntimeInterruption());
    operations.runner.cancel(scope, 'native-mode-start');
    await settled;
    await openedRuntime?.operations.resetOrDisposeRuntime();
  }
});

it('retires the old Judge observation writer while reclaim preserves the late resume witness and continuation', async () => {
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414161';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('stage-one'), step('judge', { execution: { executionTarget: { kind: 'detached_run' },
      conversation: { kind: 'fresh' }, settings: { coordinationHelperQuietReport: { afterMinutes: 3 } } } }), step('judge-next', { execution: {
        executionTarget: { kind: 'detached_run' }, conversation: { kind: 'from_step', producer: { blockId: 'judge', scope: { kind: 'current' } } },
      } })] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, state: 'claimed',
    origin: { kind: 'direct' }, acceptedEnvelope });
  const interrupted = new AbortController();
  let currentAttempt = 1;
  const conflict = () => Object.assign(new Error('currentness_conflict'), {
    response: { status: 409, data: { error: 'currentness_conflict' } },
  });
  // The HTTP/database boundary enforces the server's exact claimed-attempt
  // predicate, which the in-memory boundary does not model itself.
  const storage = { execute: async (operation: WorkflowRunStorageTestkitOperation) => {
    if ('parentAttempt' in operation && operation.parentAttempt !== currentAttempt) throw conflict();
    return kit.execute(operation);
  } };
  let sink: ExecutionRunWorkflowObservationSink | null = null;
  let localInputId = '';
  let starts = 0;
  const providerResumeIdentity = { kind: 'provider_session.v1' as const,
    backendTarget: { kind: 'backend' as const, backendId: 'claude', sourceKind: 'built_in' as const },
    providerSessionId: 'late-native-provider-session' };
  let continuedInputId = '';
  let observing!: () => void;
  const entered = new Promise<void>(resolve => { observing = resolve; });
  const sessionInput = sessionInputBoundary();
  const detachedRun: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['detachedRun']> = {
    buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }),
    actionExecutor: { execute: async (actionId, value, context) => {
      if (actionId === 'execution.run.start') {
        starts++;
        if (starts === 2) {
          expect(value).toMatchObject({ resumeHandle: providerResumeIdentity, tellLeadWhenQuietAfterMs: 180_000 });
          expect(openRowProgress(kit, rowFor(kit, 'judge')!).execution)
            .toMatchObject({ providerResumeIdentity });
          continuedInputId = String((value as { localInputId: string }).localInputId);
          return { ok: true, result: { runId: 'judge-resumed', callId: 'next-call', sidechainId: 'next-side' } };
        }
        expect(rowFor(kit, 'stage-one')?.lifecycle).toBe('completed');
        localInputId = String((value as { localInputId: string }).localInputId);
        sink = readExecutionRunWorkflowObservationSink(context?.executionRunWorkflowObservationSink);
        if (!sink) throw new Error('Missing Judge observation writer');
        await sink.commit({ kind: 'input_accepted', runId: 'judge-native', localInputId, acceptedAtMs: 1 });
        return { ok: true, result: { runId: 'judge-native', callId: 'judge-call', sidechainId: 'judge-side' } };
      }
      if (actionId === 'execution.run.send') {
        expect(value).toMatchObject({ runId: 'judge-native', resume: true });
        return { ok: false, errorCode: 'execution_run_not_found', error: 'Host run is absent' };
      }
      if (actionId !== 'execution.run.get') throw new Error(`Unexpected Judge Action ${actionId}`);
      if (currentAttempt === 1) {
        observing();
        return await new Promise<never>((_resolve, reject) => {
          context?.signal?.addEventListener('abort', () => reject(new WorkflowRuntimeInterruption()), { once: true });
        });
      }
      // Native events outlive the first Workflow claim. A retired observer
      // must not turn a truthful storage refusal into a failed native input.
      await sink!.commit({ kind: 'usage', runId: 'judge-native', localInputId, usage: { outputTokens: 2 } });
      await sink!.commit({ kind: 'provider_resume_identity', runId: 'judge-native', localInputId,
        providerResumeIdentity });
      const resumed = (value as { runId: string }).runId === 'judge-resumed';
      return { ok: true, result: { run: {
        runId: resumed ? 'judge-resumed' : 'judge-native', callId: 'judge-call', sidechainId: 'judge-side', intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1,
        resumeHandle: providerResumeIdentity,
        inputTurns: { occurrenceId: 'judge-occurrence', last: { turnId: 'judge-turn', inputIds: [resumed ? continuedInputId : localInputId],
          state: 'completed', result: { kind: 'text', value: 'done' } } },
      } } };
    } },
  };
  const coordinate = workflowDaemonProcess({ directory, storage, sessionInput, detachedRun });
  const claim = { runId, attempt: 1, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope };
  const first = coordinate({ ...claim, signal: interrupted.signal });
  void first.catch(() => undefined);
  try {
    await Promise.race([entered, first.then(() => { throw new Error('Judge did not enter native observation'); })]);
    const judge = rowFor(kit, 'judge')!;
    currentAttempt = 2;
    // A live writer's refusal remains visible; no retry or conflict swallowing.
    await expect(sink!.commit({ kind: 'usage', runId: 'judge-native', localInputId, usage: { outputTokens: 2 } }))
      .rejects.toMatchObject({ response: { status: 409, data: { error: 'currentness_conflict' } } });
    interrupted.abort(new WorkflowRuntimeInterruption());
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    await expect(sink!.commit({ kind: 'input_accepted', runId: 'judge-native', localInputId: 'foreign', acceptedAtMs: 1 }))
      .rejects.toThrow('workflow_invocation_fact_conflict');
    await expect(workflowDaemonProcess({ directory, storage, sessionInput, detachedRun })({ ...claim,
      attempt: 2, expectedRevision: kit.run().revision })).resolves.toMatchObject({ state: 'succeeded' });
    expect(rowFor(kit, 'judge')).toMatchObject({ id: judge.id, lifecycle: 'completed' });
    expect(openRowProgress(kit, rowFor(kit, 'judge')!).result).toBe('done');
    expect(openRowProgress(kit, rowFor(kit, 'judge')!).execution).toMatchObject({ providerResumeIdentity });
    expect(rowFor(kit, 'judge-next')?.lifecycle).toBe('completed');
    expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
    expect(starts).toBe(2);
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['stage-one']);
  } finally {
    interrupted.abort(new WorkflowRuntimeInterruption());
    await first.catch(() => undefined);
  }
});

it.each([null, 3])('retains the quiet choice (%s) and settles a detached Workflow danger refusal when its Agent swallows the tool error', async afterMinutes => {
  const native = await installedNativeWorkflowFixture();
  const { directory, machineId, accountId, credentials, executor } = native;
  const pluginId = 'acme.workflow-refusal';
  const runId = '41414141-4141-4141-8141-414141414164';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
    ...retainedConversationDefaults(), permissionMode: 'default',
    settings: { coordinationHelperQuietReport: { afterMinutes: 21 } },
    agentTarget: { kind: 'agent', identity: { pluginId, localId: 'default' } } },
    blocks: [step('danger', { execution: { executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' },
      settings: { coordinationHelperQuietReport: { afterMinutes } } } })] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, machineId, accountId });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId, state: 'claimed', origin: { kind: 'direct' }, acceptedEnvelope });
  let context: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunRuntimeContextV1 | undefined;
  let opened!: () => void;
  const nativeOpened = new Promise<void>(resolve => { opened = resolve; });
  // Only the external native Agent implementation is substituted. It never
  // publishes completion after swallowing its tool error: the host must settle.
  const agentRuntime: import('@happier-dev/plugin-sdk/agents/runtime').AgentRuntime = { sessions: {
    open: createFixtureConversationOpener(async (_request, nativeContext) => {
      context = nativeContext;
      let listener: ((event: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunConversationEventV1) => void) | undefined;
      return {
        async send(input) {
          listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
          return { status: 'admitted' };
        },
        async cancel(input) {
          listener?.({ kind: 'turn-cancelled', turnId: input.turnId, cause: input.reason });
          return { status: 'requested', turnId: input.turnId };
        },
        watch(next) { listener = next; opened(); return { dispose() { listener = undefined; } }; },
        async dispose() {},
      };
    }),
  } };
  const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
    agents: {
    default: { declaration: { title: 'Workflow refusal fixture', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny', executionRunContext: { versions: [1] } } } },
      factory: async () => agentRuntime,
      sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } },
  } });
  const { readCurrentContributionRegistry } = await import('@/agent/catalog/snapshot');
  const { resolveExecutablePluginRuntimeRegistry } = await import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry');
  const { createActionSettingsProvider } = await import('@/settings/actionsSettingsProvider');
  const baseline = readCurrentContributionRegistry();
  const admitted = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: directory, controller: pluginReloadController,
    runtimeOptions: { scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() } },
    plugins: [{ manifest: plugin.manifest, files: {
      'agent.mjs': 'let create; export function configure(callback) { create = callback; } export function createRuntime() { return create(); }',
      'daemon.mjs': `import * as leaf from './agent.mjs';
        export function configure(callback) { leaf.configure(callback); return { activate }; }
        export function activate(api) { api.agents.register('default', leaf.createRuntime, {
          sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } }); }`,
    }, instantiateCommittedModule(module) {
      return configureNativeWorkflowAgent(module, agentRuntime);
    } }] });
  onTestFinished(async () => {
    await admitted.dispose();
    await pluginReloadController.adoptPreparedRuntimeRegistry({
      registry: await resolveExecutablePluginRuntimeRegistry({ contributes: baseline, pluginIds: [] }),
      changedPluginIds: [pluginId], runningSessionDisposition: 'retainRunningSessions',
    });
    vi.unstubAllEnvs(); reloadConfiguration();
  });
  const abort = new AbortController();
  const pending = workflowDaemonProcess({ directory, machineId, accountId, credentials, storage: kit, detachedRun: { actionExecutor: executor,
    // The private daemon ingress authenticates this root before stamping detached work.
    buildActionContext: () => ({ surface: 'agent', authority: 'account_automation', authenticatedLocalRootCustody: native.localRootCustody }) } })({ runId, attempt: 1,
      expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope, signal: abort.signal });
  void pending.catch(() => undefined);
  try {
    await Promise.race([nativeOpened, pending.then(result => { throw new Error(`Workflow ended before native Action: ${JSON.stringify(result)}`); })]);
    expect(context?.session).toBeUndefined();
    await expect(context!.services.actions.execute('execution.run.permission.respond', {
      runId: 'other-run', requestId: 'other-permission', approved: true,
    })).rejects.toMatchObject({ code: 'approval_requester_unavailable' });
    await expect(pending).resolves.toMatchObject({ state: 'interrupted' });
    const leaf = rowFor(kit, 'danger');
    expect(leaf).toMatchObject({ lifecycle: 'failed' });
    expect(openRowProgress(kit, leaf!)).toMatchObject({ reason: { code: 'approval_requester_unavailable' } });
    const execution = openRowProgress(kit, leaf!).execution;
    if (execution?.kind !== 'detached_run') throw new Error('Missing the failed native input');
    const observed = ExecutionRunGetResponseSchema.parse(await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
      { runId: execution.runId }, { rpcContext: native.rpcContext }));
    expect(observed.run).toMatchObject({ status: 'failed',
      error: { code: 'approval_requester_unavailable' }, inputTurns: { last: {
        state: 'failed', inputIds: [execution.localInputId],
      } } });
    const { readRetainedExecutionRunRecord } = await import('@/daemon/executionRunRegistry');
    const retained = await readRetainedExecutionRunRecord(execution.runId);
    expect(retained?.state.launch).toMatchObject({
      tellLeadWhenQuietAfterMs: afterMinutes === null ? null : afterMinutes * 60_000,
    });
    expect(kit.run()).toMatchObject({ state: 'interrupted' });
  } finally {
    abort.abort(new WorkflowRuntimeInterruption());
    const execution = rowFor(kit, 'danger') ? openRowProgress(kit, rowFor(kit, 'danger')!).execution : undefined;
    if (execution?.kind === 'detached_run') await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
      { runId: execution.runId }, { rpcContext: native.rpcContext });
    await pending.catch(() => undefined);
  }
});

it.each(['before-native-admission', 'active', 'allowed'] as const)('persists a delayed native permission through the exact Workflow input after a reclaim or an Ask (%s)', async phase => {
  const native = await installedNativeWorkflowFixture();
  const { directory, machineId, accountId, credentials, executor } = native;
  const runId = '41414141-4141-4141-8141-414141414163';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
    ...retainedConversationDefaults(), permissionMode: 'default',
    agentTarget: { kind: 'agent', identity: { pluginId: 'acme.permission-reclaim', localId: 'default' } } },
    blocks: [step('judge', { execution: { executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' } } })] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, machineId, accountId,
    authenticatedStarterV1: { requestRef: 'allowed-start', requester: { serverId: 'server-1', accountId } } });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId, state: 'claimed', origin: { kind: 'direct' }, acceptedEnvelope });
  let currentAttempt = 1;
  let permissionPersisted!: (requestId: string) => void;
  const persistedPermission = new Promise<string>(resolve => { permissionPersisted = resolve; });
  const refusedWrites: Array<Readonly<{ operation: string; parentAttempt: number; currentAttempt: number }>> = [];
  const storage = { execute: async (operation: WorkflowRunStorageTestkitOperation) => {
    if ('parentAttempt' in operation && operation.parentAttempt !== currentAttempt) {
      refusedWrites.push({ operation: String(operation.operation), parentAttempt: Number(operation.parentAttempt), currentAttempt });
      throw Object.assign(new Error('currentness_conflict'), { response: { status: 409, data: { error: 'currentness_conflict' } } });
    }
    const result = await kit.execute(operation);
    const judge = rowFor(kit, 'judge');
    const interaction = judge ? openRowProgress(kit, judge).interaction : undefined;
    if ((currentAttempt === 2 || phase === 'allowed') && isWorkflowJsonObject(interaction) && isWorkflowJsonObject(interaction.requests)) {
      const requestId = Object.keys(interaction.requests)[0];
      if (requestId) permissionPersisted(requestId);
    }
    return result;
  } };
  let releaseProvision!: () => void;
  const provision = new Promise<void>(resolve => { releaseProvision = resolve; });
  let nativeContext: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunRuntimeContextV1 | undefined;
  let nativeReady!: () => void;
  const nativeOpened = new Promise<void>(resolve => { nativeReady = resolve; });
  let finishNative!: () => void;
  let nativeOpens = 0;
  const agentRuntime: import('@happier-dev/plugin-sdk/agents/runtime').AgentRuntime = {
    sessions: {
      open: createFixtureConversationOpener(async (_request, context) => {
        nativeOpens++;
        await provision;
        nativeContext = context;
        let listener: ((event: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunConversationEventV1) => void) | undefined;
        return {
          async send({ delivery, inputIds }) {
            const { turnId } = delivery;
            listener?.({ kind: 'input-accepted', inputIds, delivery });
            listener?.({ kind: 'turn-start', turnId, startedBy: 'host' });
            finishNative = () => {
              listener?.({ kind: 'message-delta', turnId, channel: 'assistant', text: 'done' });
              listener?.({ kind: 'turn-complete', turnId });
            };
            nativeReady();
            return { status: 'admitted' };
          },
          async cancel({ turnId, reason }) {
            listener?.({ kind: 'turn-cancelled', turnId, cause: reason });
            return { status: 'requested', turnId };
          },
          watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
          async dispose() {},
        };
      }),
    },
  };
  const plugin = definePlugin({ id: 'acme.permission-reclaim', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, agents: {
    default: { declaration: { title: 'Permission reclaim fixture', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny', executionRunContext: { versions: [1] } } } },
      factory: async () => agentRuntime,
      sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } },
  } });
  const { readCurrentContributionRegistry } = await import('@/agent/catalog/snapshot');
  const { resolveExecutablePluginRuntimeRegistry } = await import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry');
  const baselineContributes = readCurrentContributionRegistry();
  const admitted = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: directory, controller: pluginReloadController,
    plugins: [{ manifest: plugin.manifest,
    files: { 'agent.mjs': 'let create; export function configure(callback) { create = callback; } export function createRuntime() { return create(); }',
      'daemon.mjs': `import * as leaf from './agent.mjs';
        export function configure(callback) { leaf.configure(callback); return { activate }; }
        export function activate(api) { api.agents.register('default', leaf.createRuntime, {
          sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } }); }` },
    // Physical registration and native factory stay real; only the external
    // public SDK Agent implementation and its loading lifetime are supplied.
    instantiateCommittedModule(module) {
      return configureNativeWorkflowAgent(module, agentRuntime);
    },
  }] });
  onTestFinished(async () => {
    await admitted.dispose();
    await pluginReloadController.adoptPreparedRuntimeRegistry({
      registry: await resolveExecutablePluginRuntimeRegistry({ contributes: baselineContributes, pluginIds: [] }),
      changedPluginIds: ['acme.permission-reclaim'], runningSessionDisposition: 'retainRunningSessions',
    });
  });
  expect(admitted.registry.pluginDiagnosticsByPluginId['acme.permission-reclaim'] ?? []).toEqual([]);
  let firstWaiting!: () => void;
  let reclaimedWaiting!: () => void;
  const firstObservation = new Promise<void>(resolve => { firstWaiting = resolve; });
  const reclaimedObservation = new Promise<void>(resolve => { reclaimedWaiting = resolve; });
  let waitCount = 0;
  let latestContext: Parameters<typeof executor.execute>[2];
  const detachedRun: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['detachedRun']> = {
    // The private daemon ingress authenticates this root before stamping detached work.
    buildActionContext: () => ({ surface: 'agent', authority: 'account_automation', authenticatedLocalRootCustody: native.localRootCustody }),
    actionExecutor: { execute: (actionId, input, context) => {
      latestContext = context;
      const waiting = executor.execute(actionId, input, context);
      if (actionId === 'execution.run.get') {
        if (++waitCount === 1) firstWaiting();
        else reclaimedWaiting();
      }
      return waiting;
    } },
  };
  if (phase === 'allowed') {
    const { permissionAnswered } = await runAllowedFirstMessage();
    expect(permissionAnswered).toMatchObject({ kind: 'approval', status: 'approved' });
    expect(rowFor(kit, 'judge')).toMatchObject({ lifecycle: 'completed' });
    expect(nativeOpens).toBe(1);
    return;
  }
  /** The person allows the step's first message; the approval replay starts the Agent, which asks before the step looks. */
  async function runAllowedFirstMessage() {
    let approval: ReturnType<typeof ApprovalRequestV2Schema.parse> | undefined;
    let asking: Parameters<typeof executor.execute>[2];
    let permissionAnswered: unknown;
    // Artifact persistence and the installed Machine transport are the boundaries; asking, deciding and replaying are real.
    const owner = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'first-message' }; },
      approvalsGet: async () => approval ?? null,
      approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
      executionRunStart: async (_sessionId, request, options) => {
        expect(options?.permissionRequestStore).toBeUndefined();
        const { executionRunPermissionRequestStore: _store, executionRunWorkflowObservationSink: _sink, ...replay } = asking!;
        const started = await executor.execute('execution.run.start', request, { ...replay, actionsSettings: undefined,
          ...readHeldWorkflowStepInteraction({ executionRunWorkflowRunId: options?.workflowRunId, actionRequestId: options?.actionRequestId }) });
        if (!started.ok) throw new Error(JSON.stringify(started));
        return started.result;
      } } as Parameters<typeof createActionExecutor>[0]);
    const runWorkflow = workflowDaemonProcess({ directory, machineId, accountId, credentials, storage,
      detachedRun: { buildActionContext: execution => ({ ...buildWorkflowActionContext(execution), serverId: 'server-1', runtimeAccountId: accountId,
          authenticatedLocalRootCustody: native.localRootCustody,
          actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'execution.run.start': { approvalRequiredSurfaces: ['agent'] } } }) }),
        actionExecutor: { execute: (actionId, input, context) => {
          if (actionId === 'execution.run.start') { asking = context; return owner.execute(actionId, input, context); }
          return actionId === 'approval.request.get' ? owner.execute(actionId, input, context) : executor.execute(actionId, input, context);
        } } },
      action: { executor: { execute: async () => { throw new Error('No Action step runs here'); } }, buildContext: () => { throw new Error('No Action step runs here'); },
        observeApproval: async ({ artifactId }) => {
          releaseProvision();
          expect(await owner.execute('approval.request.decide', { artifactId, decision: 'approve' }, { surface: 'ui', authority: 'present_user',
            serverId: 'server-1', runtimeAccountId: accountId, actionCaller: { kind: 'host' }, actionRequestId: 'allow' })).toMatchObject({ ok: true });
          await nativeOpened;
          const asked = nativeContext!.services.interactions.requestApproval({ kind: 'approval', title: 'Allow read-only inspection?',
            subject: { kind: 'tool', name: 'Bash', input: { command: 'pwd' } } });
          void asked.catch(() => undefined);
          const requestId = await Promise.race([persistedPermission, asked.then(result => {
            throw new Error(`The Agent's question never reached the person: ${JSON.stringify(result)}`);
          })]);
          // The Agent is still answering when the step goes on.
          void (async () => {
            const execution = await vi.waitFor(() => {
              const current = openRowProgress(kit, rowFor(kit, 'judge')!).execution;
              if (current?.kind !== 'detached_run') throw new Error('The step has not gone on yet');
              return current;
            });
            await native.rpc.invokeLocal(RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND,
              { runId: execution.runId, requestId, approved: true }, { rpcContext: native.rpcContext });
            permissionAnswered = await asked;
            finishNative();
          })();
          return { ok: true, result: null };
        } } as never });
    await expect(runWorkflow({ runId, attempt: 1, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope }))
      .resolves.toMatchObject({ state: 'succeeded' });
    return { permissionAnswered };
  }
  const interrupted = new AbortController();
  const claim = { runId, attempt: 1, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope };
  const first = workflowDaemonProcess({ directory, machineId, accountId, credentials, storage, detachedRun })({ ...claim, signal: interrupted.signal });
  void first.catch(() => undefined);
  let reclaimed: ReturnType<ReturnType<typeof workflowDaemonProcess>> | undefined;
  const reclaimAbort = new AbortController();
  try {
    if (phase === 'active') releaseProvision();
    await Promise.race([firstObservation, first.then(result => {
      throw new Error(`Workflow settled before exact input observation: ${JSON.stringify(result)}`);
    })]);
    const judge = rowFor(kit, 'judge')!;
    const execution = openRowProgress(kit, judge).execution;
    if (execution?.kind !== 'detached_run') throw new Error('Missing exact detached input');
    const nativeRunId = execution.runId;
    if (phase === 'active') await Promise.race([nativeOpened, first.then(result => {
      throw new Error(`Workflow settled before the native turn started: ${JSON.stringify(result)}`);
    })]);
    currentAttempt = 2;
    interrupted.abort(new WorkflowRuntimeInterruption());
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    reclaimed = workflowDaemonProcess({ directory, machineId, accountId, credentials, storage, detachedRun })({ ...claim,
      attempt: 2, expectedRevision: kit.run().revision, signal: reclaimAbort.signal });
    void reclaimed.catch(() => undefined);
    await Promise.race([reclaimedObservation, reclaimed.then(result => {
      throw new Error(`Reclaimed Workflow settled before exact input observation: ${JSON.stringify(result)}`);
    })]);
    const context = latestContext;
    if (!context?.actionCaller || context.actionCaller.kind !== 'workflowRun') throw new Error('Missing current Workflow context');
    // Settled observations deliberately accept a rebind without changing a
    // native target. Scope-mismatch controls require an active native Run.
    expect(ExecutionRunGetResponseSchema.parse(await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
      { runId: nativeRunId }, { rpcContext: native.rpcContext })).run.status).toBe('running');
    const { AgentStateRequestStore } = await import('@/agent/permissions/agentStateRequestStore');
    const foreignStore = new AgentStateRequestStore({ logPrefix: '[foreign invocation]', target: {
      scopeId: 'foreign-invocation', readState: () => ({}), updateState: () => { throw new Error('Foreign scope was mutated'); },
    } });
    for (const mismatch of [
      { inputId: 'foreign-input', context },
      { inputId: execution.localInputId, context: { ...context,
        actionCaller: { ...context.actionCaller, runId: 'foreign-workflow' } } },
      { inputId: execution.localInputId, context: { ...context, executionRunPermissionRequestStore: foreignStore } },
    ]) {
      await expect(executor.execute('execution.run.get', { sessionId: null, runId: nativeRunId,
        waitForInputId: mismatch.inputId }, mismatch.context)).resolves.toMatchObject({ ok: false,
        errorCode: 'execution_run_invalid_action_input' });
    }
    releaseProvision();
    await nativeOpened;
    const approval = nativeContext!.services.interactions.requestApproval({ kind: 'approval', title: 'Allow read-only inspection?',
      subject: { kind: 'tool', name: 'Bash', input: { command: 'pwd' } } });
    void approval.catch(() => undefined);
    const requestId = await Promise.race([persistedPermission, approval.then(result => {
      throw new Error(`Native interaction settled before its prompt persisted: ${JSON.stringify({ result, refusedWrites })}`);
    })]);
    expect(projectWorkflowPermissionRequests(openRowProgress(kit, rowFor(kit, 'judge')!)))
      .toMatchObject([{ requestId, tool: 'Bash' }]);
    const readRun = async (includeStructured: boolean) => ExecutionRunGetResponseSchema.parse(
      await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
        { runId: nativeRunId, includeStructured }, { rpcContext: native.rpcContext }));
    expect(await readRun(false)).not.toHaveProperty('permissionOffers');
    expect((await readRun(true)).permissionOffers).toEqual([
      { requestId, tool: 'Bash', arguments: { command: 'pwd' }, createdAt: expect.any(Number) },
    ]);
    await expect(native.rpc.invokeLocal(RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND,
      { runId: nativeRunId, requestId, approved: true }, { rpcContext: native.rpcContext })).resolves.toEqual({ ok: true });
    await expect(approval).resolves.toMatchObject({ kind: 'approval', status: 'approved' });
    expect(projectWorkflowPermissionRequests(openRowProgress(kit, rowFor(kit, 'judge')!))).toEqual([]);
    finishNative();
    await expect(reclaimed).resolves.toMatchObject({ state: 'succeeded' });
    expect(rowFor(kit, 'judge')).toMatchObject({ id: judge.id, lifecycle: 'completed' });
    expect(nativeOpens).toBe(1);
    expect(refusedWrites).toEqual([]);
  } finally {
    releaseProvision(); interrupted.abort(new WorkflowRuntimeInterruption()); reclaimAbort.abort(new WorkflowRuntimeInterruption());
    const execution = rowFor(kit, 'judge') ? openRowProgress(kit, rowFor(kit, 'judge')!).execution : undefined;
    if (execution?.kind === 'detached_run') await native.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
      { runId: execution.runId }, { rpcContext: native.rpcContext });
    await first.catch(() => undefined); await reclaimed?.catch(() => undefined);
    vi.unstubAllEnvs(); reloadConfiguration();
  }
});

it.each([
  'person stops the Run', 'person stops the turn', 'person stops the Run then the computer restarts',
  'person stops the turn then the computer restarts', 'agent stops the Run',
  'person stops the Run then stops the Workflow', 'person stops the Workflow then stops the Run',
  'person stops a mapped Run',
  'computer stops', 'Home disconnects', 'Home returns before Stop', 'Home withdraws access', 'Workflow record is deleted',
  'first input waits for Home', 'second input waits for Home', 'computer restarts while the second input waits for Home',
  'person stops while the second input waits for Home', 'connection is refused during second launch',
  'purpose Account is missing at second launch', 'purpose sign-in has ended at second launch',
  'purpose access has been withdrawn at second launch', 'purpose access is withdrawn during second launch wait',
] as const)('settles a detached Workflow step when the %s', async interruption => {
  const homeDisconnects = interruption === 'Home disconnects' || interruption === 'Home returns before Stop';
  const homeWithdrawsAccess = interruption === 'Home withdraws access';
  const workflowRecordIsDeleted = interruption === 'Workflow record is deleted';
  const homeRefuses = homeWithdrawsAccess || workflowRecordIsDeleted;
  const refusalStatus = interruption === 'purpose Account is missing at second launch' ? 404
    : interruption === 'purpose sign-in has ended at second launch' ? 401
    : interruption === 'purpose access has been withdrawn at second launch'
      || interruption === 'purpose access is withdrawn during second launch wait' ? 403 : undefined;
  const withdrawalDuringWait = interruption === 'purpose access is withdrawn during second launch wait';
  const refusedConnection = interruption === 'connection is refused during second launch';
  const launchOutage = interruption.endsWith('waits for Home') || refusedConnection || refusalStatus !== undefined;
  const inputsBeforeOutage = interruption === 'first input waits for Home' ? 0 : 1;
  const personStopsChild = interruption.startsWith('person stops') && !launchOutage;
  const agentStopsChild = interruption === 'agent stops the Run';
  const restartAfterStop = personStopsChild && interruption.endsWith('computer restarts');
  const stopWorkflow = personStopsChild && interruption.includes('stops the Workflow');
  const mapRows = interruption === 'person stops a mapped Run';
  const delivered: string[] = [];
  const rejectedCatalogRead = Promise.withResolvers<void>();
  let catalogOnline = !launchOutage;
  let gatewayReplies = 0;
  let refusalReplies = 0;
  const native = await installedNativeWorkflowFixture(launchOutage ? async url => {
    const purposePath = CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 + '/purposes';
    if (new URL(url).pathname !== purposePath) return undefined;
    if (delivered.length >= inputsBeforeOutage) {
      if (refusalStatus !== undefined && (!withdrawalDuringWait || catalogOnline)) {
        refusalReplies++;
        const error = refusalStatus === 401 ? 'unauthorized' : refusalStatus === 403 ? 'forbidden' : 'account_not_found';
        return { status: refusalStatus, data: { error } };
      }
      if (!catalogOnline) {
        gatewayReplies++;
        rejectedCatalogRead.resolve();
        if (refusedConnection) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        return { status: 503, data: 'Gateway unavailable' };
      }
    }
    return { status: 200, data: { status: 'present', revision: 1,
      content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') } } };
  } : undefined);
  const { directory, machineId, accountId, credentials, rpcContext } = native;
  const pluginId = 'acme.workflow-background-restart';
  const runId = randomUUID();
  const runStep = (id: string) => step(id, {
    execution: { executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' } },
  });
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
    permissionMode: 'default', agentTarget: { kind: 'agent', identity: { pluginId, localId: 'default' } },
  }, blocks: mapRows ? [{
    kind: 'loop', id: 'group', body: [runStep('background')],
    repetition: { kind: 'items', items: { kind: 'literal', value: ['first', 'held', 'last'] },
      execution: 'parallel', failurePolicy: 'collect_outcomes' },
  }, {
    ...runStep('after'),
    input: [{ kind: 'result', producer: { blockId: 'group', scope: { kind: 'current' } }, path: [] }],
  }] : ['before', 'background', 'after'].map(runStep) };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, machineId, accountId });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId, state: 'claimed', origin: { kind: 'direct' }, acceptedEnvelope });
  let homeUnavailableAt = 0;
  let homePhase: 'online' | 'unavailable' | 'refused' = 'online';
  const attempts = { firstUnavailableOperation: '', refused: false };
  const storage = { execute: async (operation: WorkflowRunStorageTestkitOperation) => {
    if (homePhase === 'unavailable') {
      attempts.firstUnavailableOperation ||= operation.operation;
      if (homeWithdrawsAccess) {
        throw new SavedHttpHomeUnavailableError({ status: 'auth_failed', statusCode: 403, errorMessage: 'Access withdrawn' });
      }
      if (workflowRecordIsDeleted) {
        throw Object.assign(new Error('Workflow record not found'), {
          isAxiosError: true,
          config: { method: 'post', url: `http://127.0.0.1${WORKFLOW_RUN_STORAGE_HTTP_PATH}` },
          response: { status: 404, data: { error: 'run_not_found' } },
        });
      }
      // A proxy in front of a restarting Home answers for it.
      if (interruption === 'Home returns before Stop') throw Object.assign(new Error('Bad gateway'), { response: { status: 502 } });
      throw new SavedHttpHomeUnavailableError({ status: 'retry_later', errorMessage: 'Home identity probe returned 503' });
    }
    if (homePhase === 'refused') {
      attempts.refused = true;
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    }
    return await kit.execute(operation);
  } };
  const backgroundTurn: { finish?: () => void } = {};
  const backgroundStarted = Promise.withResolvers<void>();
  const agentRuntime: import('@happier-dev/plugin-sdk/agents/runtime').AgentRuntime = { sessions: {
    open: createFixtureConversationOpener(async () => {
      let listener: ((event: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunConversationEventV1) => void) | undefined;
      return {
        async send({ delivery, inputIds }) {
          delivered.push(...inputIds);
          if (delivered.length === 2 && (homeDisconnects || homeRefuses)) {
            homeUnavailableAt = Date.now();
            homePhase = 'unavailable';
          }
          listener?.({ kind: 'input-accepted', inputIds, delivery });
          listener?.({ kind: 'turn-start', turnId: delivery.turnId, startedBy: 'host' });
          if (delivered.length === 2) {
            if (homeDisconnects || homeRefuses) listener?.({ kind: 'usage-observed', observationId: 'background-usage',
              turnId: delivery.turnId, source: 'provider', scope: 'turn_delta',
              tokens: { input: 8, output: 4, reasoning: null, cacheRead: null, cacheWrite: null, total: null } });
            backgroundTurn.finish = () => {
              listener?.({ kind: 'message-delta', turnId: delivery.turnId, channel: 'assistant', text: 'background answer' });
              listener?.({ kind: 'turn-complete', turnId: delivery.turnId });
            };
            backgroundStarted.resolve();
          }
          else {
            listener?.({ kind: 'message-delta', turnId: delivery.turnId, channel: 'assistant', text: 'done' });
            listener?.({ kind: 'turn-complete', turnId: delivery.turnId });
          }
          return { status: 'admitted' };
        },
        async cancel({ turnId, reason }) {
          listener?.({ kind: 'turn-cancelled', turnId, cause: reason });
          return { status: 'requested', turnId };
        },
        watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
        async dispose() {},
      };
    }),
  } };
  const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, agents: {
    default: { declaration: { title: 'Workflow background fixture', runtime: { kind: 'custom' }, primary: 'sessions',
      ...(launchOutage ? { connectedAccounts: [{ purpose: 'primary',
        service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' } }] } : {}),
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny', executionRunContext: { versions: [1] } } } },
      factory: async () => agentRuntime,
      sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } },
  } });
  const { readCurrentContributionRegistry } = await import('@/agent/catalog/snapshot');
  const { resolveExecutablePluginRuntimeRegistry } = await import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry');
  const { createActionSettingsProvider } = await import('@/settings/actionsSettingsProvider');
  const baseline = readCurrentContributionRegistry();
  const admitted = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: directory, controller: pluginReloadController,
    runtimeOptions: { scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() } },
    plugins: [{ manifest: plugin.manifest, files: {
      'agent.mjs': 'let create; export function configure(callback) { create = callback; } export function createRuntime() { return create(); }',
      'daemon.mjs': `import * as leaf from './agent.mjs';
        export function configure(callback) { leaf.configure(callback); return { activate }; }
        export function activate(api) { api.agents.register('default', leaf.createRuntime, {
          sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } }); }`,
    }, instantiateCommittedModule(module) {
      return configureNativeWorkflowAgent(module, agentRuntime);
    } }] });
  onTestFinished(async () => {
    await admitted.dispose();
    await pluginReloadController.adoptPreparedRuntimeRegistry({
      registry: await resolveExecutablePluginRuntimeRegistry({ contributes: baseline, pluginIds: [] }),
      changedPluginIds: [pluginId], runningSessionDisposition: 'retainRunningSessions',
    });
    vi.unstubAllEnvs(); reloadConfiguration();
  });

  const abort = new AbortController();
  const coordinate = (actionExecutor: RpcActionExecutor) => workflowDaemonProcess({
    directory, machineId, accountId, credentials, storage,
    detachedRun: { actionExecutor,
      buildActionContext: () => ({ surface: 'agent', authority: 'account_automation', authenticatedLocalRootCustody: native.localRootCustody }) },
  });
  const claim = { runId, attempt: 1, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope };
  const first = coordinate(native.executor)({ ...claim, signal: abort.signal });
  void first.catch(() => undefined);
  try {
    if (launchOutage) {
      const expectLaunchRefusal = async () => {
        await expect(first).resolves.toMatchObject({ state: 'interrupted' });
        const background = rowFor(kit, 'background')!;
        expect(background.lifecycle).toBe('failed');
        expect(openRowProgress(kit, background).reason?.code).toBe('connected_services_default_unavailable');
        expect(refusalReplies).toBe(1);
        expect(delivered).toHaveLength(1);
      };
      if (refusalStatus !== undefined && !withdrawalDuringWait) {
        await expectLaunchRefusal();
        expect(gatewayReplies).toBe(0);
        return;
      }
      await Promise.race([rejectedCatalogRead.promise, first.then(result => {
        throw new Error('Workflow settled without a catalog read: ' + result.state + ': '
          + kit.rows().map(({ index }) => openRowProgress(kit, index).reason?.code).join(','));
      })]);
      const row = rowFor(kit, inputsBeforeOutage === 0 ? 'before' : 'background')!;
      expect(row).toMatchObject({ lifecycle: 'pending' });
      expect(delivered).toHaveLength(inputsBeforeOutage);
      if (interruption === 'person stops while the second input waits for Home') {
        await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
          .resolves.toMatchObject({ intent: 'cancel_requested' });
        abort.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        await expect(first).resolves.toMatchObject({ state: 'cancelled' });
        expect(delivered).toHaveLength(inputsBeforeOutage);
        return;
      }
      if (interruption === 'computer restarts while the second input waits for Home') {
        abort.abort(new WorkflowRuntimeInterruption());
        await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await native.shutdown();
        catalogOnline = true;
        const resumed = coordinate(native.restart().executor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision });
        void resumed.catch(() => undefined);
        await Promise.race([backgroundStarted.promise, resumed.then(result => { throw new Error('Reclaim settled early: ' + result.state); })]);
        backgroundTurn.finish?.();
        await expect(resumed).resolves.toMatchObject({ state: 'succeeded' });
        expect(delivered).toHaveLength(3);
        expect(new Set(delivered).size).toBe(3);
        return;
      }
      vi.setSystemTime(Date.now() + 120_000);
      catalogOnline = true;
      if (withdrawalDuringWait) {
        await expectLaunchRefusal();
        expect(gatewayReplies).toBeGreaterThan(0);
        return;
      }
    }
    await Promise.race([backgroundStarted.promise, first.then(result => {
      const reasons = kit.rows().map(({ index }) => openRowProgress(kit, index).reason?.code);
      throw new Error(`Workflow settled before the background input: ${result.state}: ${reasons.join(',')}`);
    })]);
    if (launchOutage) {
      backgroundTurn.finish?.();
      await expect(first).resolves.toMatchObject({ state: 'succeeded' });
      expect(delivered).toHaveLength(3);
      expect(new Set(delivered).size).toBe(3);
      return;
    }
    if (homeDisconnects || homeRefuses) {
      // The Agent has begun the turn. Its first progress write to Home
      // fails before the provider reports completion.
      await vi.waitFor(() => expect(attempts.firstUnavailableOperation).toBe('invocations.fact'));
      if (homeDisconnects) {
        vi.setSystemTime(homeUnavailableAt + 5_000);
        homePhase = 'refused';
      }
      const localInputId = delivered[1]!;
      const nativeRunId = deriveExecutionRunIdFromActionRequestId(`${localInputId}:execution-run-start`);
      const readNative = async () => ExecutionRunGetResponseSchema.parse(await native.rpc.invokeLocal(
        SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: nativeRunId, includeStructured: false }, { rpcContext },
      ));
      if (interruption === 'Home returns before Stop') {
        abort.abort(new WorkflowRuntimeInterruption());
        await first.catch(() => undefined);
        vi.setSystemTime(homeUnavailableAt + 120_000);
        homePhase = 'online';

        const stop = new AbortController();
        const observing = Promise.withResolvers<void>();
        const resumedExecutor: RpcActionExecutor = { execute: async (actionId, input, context) => {
          if (actionId === 'execution.run.get' && typeof input === 'object' && input !== null
            && 'waitForInputId' in input && input.waitForInputId === localInputId) observing.resolve();
          return await native.executor.execute(actionId, input, context);
        } };
        const resumed = coordinate(resumedExecutor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision, signal: stop.signal });
        void resumed.catch(() => undefined);
        try {
          await Promise.race([observing.promise, resumed.then(() => { throw new Error('Second claim did not observe the original input'); })]);
          await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
            .resolves.toMatchObject({ intent: 'cancel_requested' });
          stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          await expect(resumed).resolves.toMatchObject({ state: 'cancelled' });
          expect((await readNative()).run.inputTurns?.last).toMatchObject({ state: 'cancelled', inputIds: [localInputId] });
          expect(delivered).toHaveLength(2);
          expect(rowFor(kit, 'after')).toBeUndefined();
        } finally {
          stop.abort(new WorkflowRuntimeInterruption());
          await resumed.catch(() => undefined);
        }
        return;
      }

      backgroundTurn.finish?.();
      delete backgroundTurn.finish;
      const retained = await vi.waitFor(async () => {
        const run = (await readNative()).run;
        expect(run.inputTurns?.last?.inputIds).toEqual([localInputId]);
        expect(run.inputTurns?.last?.state).not.toBe('active');
        return run;
      });
      if (homeRefuses) {
        expect(retained.inputTurns?.last).toMatchObject({ state: 'failed' });
        expect(rowFor(kit, 'after')).toBeUndefined();
        return;
      }
      // Complete the native turn during lost Home transport, then retire this
      // attempt just as the real worker does when its lease cannot be renewed.
      abort.abort(new WorkflowRuntimeInterruption());
      await first.catch(() => undefined);
      expect(attempts.refused).toBe(true);
      expect(rowFor(kit, 'before')).toMatchObject({ lifecycle: 'completed' });
      expect(rowFor(kit, 'after')).toBeUndefined();

      vi.setSystemTime(homeUnavailableAt + 120_000);
      homePhase = 'online';
      const recovered = await coordinate(native.executor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision });
      const background = rowFor(kit, 'background')!;
      expect({ turn: retained.inputTurns?.last?.state, state: recovered.state, background: openRowProgress(kit, background).reason })
        .toEqual({ turn: 'completed', state: 'succeeded', background: undefined });
      expect(background).toMatchObject({ lifecycle: 'completed' });
      expect(openRowProgress(kit, background).result).toBe('background answer');
      expect(rowFor(kit, 'after')).toMatchObject({ lifecycle: 'completed' });
      expect(delivered).toHaveLength(3);
      expect(new Set(delivered).size).toBe(3);
      return;
    }
    const execution = await vi.waitFor(() => {
      const binding = kit.rows().map(({ index }) => openRowProgress(kit, index).execution)
        .find(execution => execution?.kind === 'detached_run' && execution.localInputId === delivered[1]);
      if (binding?.kind !== 'detached_run') throw new Error('Missing the exact background input');
      return binding;
    });
    if (personStopsChild || agentStopsChild) {
      const readRun = (rpc: typeof native.rpc, input: { runId: string; includeStructured: false }) =>
        rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, input, { rpcContext });
      const getInput = { runId: execution.runId, includeStructured: false as const };
      const turnOnly = interruption.startsWith('person stops the turn');
      const stopParent = async () => {
        await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
          .resolves.toMatchObject({ intent: 'cancel_requested' });
      };
      if (restartAfterStop) {
        abort.abort(new WorkflowRuntimeInterruption());
        await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      }
      if (stopWorkflow && interruption.startsWith('person stops the Workflow')) await stopParent();
      const active = ExecutionRunGetResponseSchema.parse(await readRun(native.rpc, getInput)).run.inputTurns;
      expect(active?.current).toMatchObject({ state: 'active', inputIds: [execution.localInputId] });
      const actionId = turnOnly ? 'execution.run.cancel_turn' : 'execution.run.stop';
      const method = getActionSpec(actionId).bindings?.rpcMethod;
      if (!method || !active?.current) throw new Error('Missing active Run stop route');
      const stopResult = await native.rpc.invokeLocal(method, {
        runId: execution.runId,
        ...(turnOnly ? { occurrenceId: active.occurrenceId, turnId: active.current.turnId } : {}),
      }, { rpcContext: agentStopsChild ? { ...rpcContext, callerAuthority: 'agent' } : rpcContext });
      expect(stopResult).toMatchObject({ ok: true });

      if (stopWorkflow) {
        if (interruption.startsWith('person stops the Run')) {
          await expect(first).resolves.toMatchObject({ state: 'interrupted' });
          await stopParent();
          await expect(coordinate(native.executor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision }))
            .resolves.toMatchObject({ state: 'cancelled' });
        } else {
          abort.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          await expect(first).resolves.toMatchObject({ state: 'cancelled' });
        }
        expect(rowFor(kit, 'after')).toBeUndefined();
        return;
      }

      if (agentStopsChild) {
        await expect(first).resolves.toMatchObject({ state: 'cancelled' });
        expect(rowFor(kit, 'background')?.lifecycle).toBe('cancelled');
        expect(rowFor(kit, 'after')).toBeUndefined();
        return;
      }

      let consumer: Pick<typeof native, 'rpc' | 'executor'> = native;
      if (restartAfterStop) {
        await native.shutdown();
        consumer = native.restart();
        await expect(coordinate(consumer.executor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision }))
          .resolves.toMatchObject({ state: 'interrupted', reason: 'stopped_by_person' });
      } else {
        await expect(first).resolves.toMatchObject({ state: 'interrupted', reason: 'stopped_by_person' });
      }
      const retained = ExecutionRunGetResponseSchema.parse(await readRun(consumer.rpc, getInput)).run;
      expect(retained.inputTurns?.last).toMatchObject({ state: 'cancelled', inputIds: [execution.localInputId], stoppedByPerson: true });
      const held = kit.rows().map(({ index }) => index).find(index => {
        if (index.lifecycle !== 'needs_attention') return false;
        const { execution: binding } = openRowProgress(kit, index);
        return binding?.kind === 'detached_run' && binding.localInputId === execution.localInputId;
      });
      if (!held) throw new Error('No stopped step to retry');
      expect(openRowProgress(kit, held).reason?.code).toBe('stopped_by_person');
      const finished = kit.rows().map(({ index }) => index).filter(index =>
        index.lifecycle === 'completed' && openRowProgress(kit, index).blockKind === 'step');
      expect(finished).toHaveLength(mapRows ? 2 : 1);
      expect(rowFor(kit, 'after')).toBeUndefined();
      expect(delivered).toHaveLength(mapRows ? 3 : 2);
      const owner = createWorkflowRunActionOwner({
        resolveAccountId: async () => accountId, storage: kit, definitions: unexpectedWorkflowDefinitions(),
        resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
        observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({
          runId, credentials, machineId, progress, getRun: input => readRun(consumer.rpc, input),
        }),
      });
      const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
      const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
        actionId: 'workflow.run.invocations.get', context, input: { runId, invocationId: held.id },
      }));
      expect(detail.invocation.recoveryAvailability).toMatchObject({
        reattach: { kind: 'unavailable' }, retry: { kind: 'available' },
      });
      const availability = detail.invocation.recoveryAvailability;
      if (availability?.retry.kind !== 'available') throw new Error('Try again is unavailable');
      const { causalInvocationIds } = availability.retry;
      expect(causalInvocationIds).toContain(held.id);
      expect(finished.filter(row => causalInvocationIds.includes(row.id))).toEqual([]);
      const continueConversation = turnOnly && !restartAfterStop;
      expect(availability.continueSameConversation.kind)
        .toBe(continueConversation ? 'available' : 'unavailable');
      const retry = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await owner.execute({
        actionId: 'workflow.run.invocations.retry', context, input: {
          runId, expectedRevision: kit.run().revision, invocation: { recordId: held.id },
          causalInvocationIds, conversation: continueConversation ? 'same_conversation' : 'fresh_agent',
          input: { kind: 'original' },
        },
      }));
      const attempt = restartAfterStop ? 3 : 2;
      expect(retry).toMatchObject({ disposition: 'accepted', invocation: { attempt: '1' } });
      await kit.execute({ operation: 'transition', runId, parentAttempt: attempt, expectedRevision: kit.run().revision,
        state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
      await expect(coordinate(consumer.executor)({ ...claim, attempt, expectedRevision: kit.run().revision }))
        .resolves.toMatchObject({ state: 'succeeded' });
      const retried = kit.rowById(retry.invocation.id)?.index;
      expect(retried?.lifecycle).toBe('completed');
      if (!retried) throw new Error('No finished retry');
      const retryExecution = openRowProgress(kit, retried).execution;
      expect(retryExecution).toMatchObject({ kind: 'detached_run', localInputId: expect.any(String) });
      if (retryExecution?.kind !== 'detached_run') throw new Error('No retry input');
      expect(retryExecution.localInputId).not.toBe(execution.localInputId);
      if (continueConversation) expect(retryExecution.runId).toBe(execution.runId);
      else expect(retryExecution.runId).not.toBe(execution.runId);
      expect(rowFor(kit, 'after')?.lifecycle).toBe('completed');
      expect(delivered).toHaveLength(mapRows ? 5 : 4);
      expect(new Set(delivered).size).toBe(delivered.length);
      expect(finished.map(row => kit.rowById(row.id)?.index.lifecycle)).toEqual(finished.map(() => 'completed'));
      return;
    }
    expect(rowFor(kit, 'before')).toMatchObject({ lifecycle: 'completed' });
    expect(rowFor(kit, 'after')).toBeUndefined();
    abort.abort(new WorkflowRuntimeInterruption());
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    await native.shutdown();

    const restarted = native.restart();
    const getRun = (input: { runId: string; includeStructured: false }) =>
      restarted.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, input, { rpcContext });
    const retained = ExecutionRunGetResponseSchema.parse(await getRun({ runId: execution.runId, includeStructured: false }));
    expect(retained.run).toMatchObject({ status: 'failed', error: { code: 'execution_run_host_lost' },
      inputTurns: { last: { state: 'failed', inputIds: [execution.localInputId] } } });

    await expect(coordinate(restarted.executor)({ ...claim, attempt: 2, expectedRevision: kit.run().revision }))
      .resolves.toMatchObject({ state: 'interrupted' });
    const original = rowFor(kit, 'background')!;
    expect(original).toMatchObject({ lifecycle: 'failed' });
    expect(openRowProgress(kit, original)).toMatchObject({ reason: { code: 'execution_run_host_lost' } });
    expect(delivered).toHaveLength(2);
    expect(rowFor(kit, 'after')).toBeUndefined();

    const ownerDependencies = {
      resolveAccountId: async () => accountId, storage: kit,
      definitions: { get: async () => { throw new Error('Unexpected Workflow definition read'); } },
      resolveEncryption: async () => ({ kind: 'available' as const, witness: currentness }),
    };
    // These are the same Action contracts the App uses for its controls. An
    // Account-only detail can open while the native observation relay reconnects.
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    const accountOwner = createWorkflowRunActionOwner(ownerDependencies);
    const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await accountOwner.execute({
      actionId: 'workflow.run.invocations.get', context, input: { runId, invocationId: original.id },
    }));
    expect(detail.invocation.recoveryAvailability).toMatchObject({
      reattach: { kind: 'unavailable' }, continueSameConversation: { kind: 'unavailable' },
      retry: { kind: 'available', causalInvocationIds: [original.id] }, continueFreshAgent: { kind: 'available' },
    });
    expect(detail.invocation.progress.uncertainPriorEffects).toEqual({ activity: 'stopped' });
    const machineOwner = createWorkflowRunActionOwner({ ...ownerDependencies,
      observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({ runId, credentials, machineId, progress, getRun }),
    });
    const retryInput = { runId, expectedRevision: kit.run().revision, invocation: { recordId: original.id },
      causalInvocationIds: [original.id], conversation: 'fresh_agent' as const, input: { kind: 'original' as const } };
    await expect(machineOwner.execute({ actionId: 'workflow.run.invocations.retry', context, input: retryInput }))
      .rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
    const retry = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await machineOwner.execute({
      actionId: 'workflow.run.invocations.retry', context, input: { ...retryInput, acknowledgeUncertainPriorEffects: true },
    }));
    expect(retry).toMatchObject({ disposition: 'accepted', invocation: { attempt: '1' } });
    await kit.execute({ operation: 'transition', runId, parentAttempt: 3, expectedRevision: kit.run().revision,
      state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
    await expect(coordinate(restarted.executor)({ ...claim, attempt: 3, expectedRevision: kit.run().revision }))
      .resolves.toMatchObject({ state: 'succeeded' });
    const replacement = kit.rowById(retry.invocation.id)!.index;
    const after = rowFor(kit, 'after')!;
    expect(replacement.lifecycle).toBe('completed');
    expect(after.lifecycle).toBe('completed');
    const before = openRowProgress(kit, rowFor(kit, 'before')!).execution;
    const retried = openRowProgress(kit, replacement).execution;
    const following = openRowProgress(kit, after).execution;
    if (before?.kind !== 'detached_run' || retried?.kind !== 'detached_run' || following?.kind !== 'detached_run') {
      throw new Error('Missing delivered background input correspondence');
    }
    expect(delivered).toEqual([before.localInputId, execution.localInputId, retried.localInputId, following.localInputId]);
  } finally {
    homePhase = 'online';
    backgroundTurn.finish?.();
    vi.useRealTimers();
    abort.abort(new WorkflowRuntimeInterruption());
    await first.catch(() => undefined);
  }
});

it('reclaims a pending Agent leaf after losing the reply to its persisted authored input', async () => {
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414141';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('first'), step('next')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, state: 'claimed',
    origin: { kind: 'direct' }, acceptedEnvelope });
  const sessionInput = sessionInputBoundary();
  let lostAdmissionReply = false;
  // Storage HTTP is the system boundary. Match the R41 durable state: the
  // first leaf's authored input is committed, but no workspace/input effect is.
  const storage = { execute: async (operation: WorkflowRunStorageTestkitOperation) => {
    const response = await kit.execute(operation);
    const first = rowFor(kit, 'first');
    if (!lostAdmissionReply && operation.operation === 'invocations.admit' && first
      && first.lifecycle === 'pending' && openRowProgress(kit, first).input !== undefined) {
      lostAdmissionReply = true;
      throw new WorkflowRuntimeInterruption();
    }
    return response;
  } };
  const claim = { runId, attempt: 1, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope };
  await expect(workflowDaemonProcess({ storage, sessionInput, directory })(claim))
    .rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
  expect(lostAdmissionReply).toBe(true);
  const pending = rowFor(kit, 'first')!;
  expect(pending.lifecycle).toBe('pending');
  expect(openRowProgress(kit, pending)).toMatchObject({ input: { document: { text: 'first' } } });
  expect(openRowProgress(kit, pending)).not.toHaveProperty('execution');
  expect(sessionInput.enqueue).not.toHaveBeenCalled();

  // The server's existing expired-lease claim preserves sealed rows and
  // advances the parent attempt. Rebuild all daemon owners over those bytes.
  await kit.execute({ operation: 'transition', runId, expectedRevision: kit.run().revision,
    state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
  await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })({ ...claim,
    attempt: 2, expectedRevision: kit.run().revision })).resolves.toMatchObject({ state: 'succeeded' });
  expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
  expect(rowFor(kit, 'first')).toMatchObject({ id: pending.id, attempt: '0', lifecycle: 'completed' });
  expect(rowFor(kit, 'next')?.lifecycle).toBe('completed');
  expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['first', 'next']);
});

it('preserves JSON and If progress when reclaim finds an admitting reply with no input receipt', async () => {
  const channel = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => channel.close());
  const directory = await projectDirectory();
  const runId = '59595959-5959-4595-8595-595959595960';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [
    step('named-ready', { result: { kind: 'json', schema: { type: 'object', properties: { ready: { type: 'boolean' } },
      required: ['ready'], additionalProperties: false } } }),
    { kind: 'if', id: 'ready-branch', when: { kind: 'compare', operator: 'eq',
      left: { kind: 'result', producer: { blockId: 'named-ready', scope: { kind: 'current' } }, path: ['ready'] },
      right: { kind: 'literal', value: true } }, then: [step('if-reply')], otherwise: [step('wrong-branch')] },
    step('after-branch'),
  ] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const firstInput = sessionInputBoundary({ 'named-ready': { kind: 'final_text', text: '{"ready":true}' } });
  const interrupted = new AbortController();
  let lost = false;
  const coordinate = workflowDaemonProcess({ directory, sessionInput: firstInput, storage: {
    execute: async (operation, options) => {
      const response = await kit.execute(operation, options);
      if (!lost && operation.operation === 'invocations.fact' && operation.lifecycle === 'admitting'
        && operation.invocationId === rowFor(kit, 'if-reply')?.id) {
        lost = true;
        interrupted.abort();
        throw new WorkflowRuntimeInterruption();
      }
      return response;
    },
  } });
  await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
    acceptedEnvelope, signal: interrupted.signal })).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
  const completed = rowFor(kit, 'named-ready')!;
  const admitting = rowFor(kit, 'if-reply')!;
  expect(completed.lifecycle).toBe('completed');
  expect(openRowProgress(kit, completed).result).toEqual({ ready: true });
  expect(admitting.lifecycle).toBe('admitting');
  expect(openRowProgress(kit, admitting)).not.toHaveProperty('execution');
  expect(firstInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['named-ready']);

  vi.spyOn(axios, 'get').mockImplementation(async url => String(url).includes('/pending')
    ? { status: 200, data: { pending: [] } } : await readSessionReadiness(String(url)));
  const secondInput = sessionInputBoundary();
  const observe = secondInput.observe.getMockImplementation()!;
  // Home has no such input until this computer sends it.
  secondInput.observe.mockImplementation(async request => secondInput.enqueue.mock.calls.length > 0 ? await observe(request)
    : { ok: true, sessionId, localId: request.localId, result: { kind: 'pending' } } as never);
  const resumed = workflowDaemonProcess({ storage: kit, directory, sessionInput: secondInput });
  await expect(resumed({ runId, attempt: 0, expectedRevision: kit.run().revision,
    accountCurrentness: currentness, acceptedEnvelope })).resolves.toMatchObject({ state: 'succeeded' });
  expect(rowFor(kit, 'named-ready')).toMatchObject({ id: completed.id, lifecycle: 'completed', contentRevision: completed.contentRevision });
  expect(rowFor(kit, 'if-reply')).toMatchObject({ id: admitting.id, attempt: '0', lifecycle: 'completed' });
  expect(rowFor(kit, 'wrong-branch')).toBeUndefined();
  expect(secondInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['if-reply', 'after-branch']);
});

describe('composed Workflow front door and claimed execution', () => {
  it.each([
    { firstFails: true, description: 'one update fails' },
    { firstFails: false, description: 'all updates succeed' },
  ])('reports the settled fleet update rollout when $description', async ({ firstFails }) => {
    const directory = await projectDirectory();
    const requestId = randomUUID();
    const actionId = 'machines.setup.updates.rollout';
    const target = (machineId: string) => ({
      homeId: 'server-1', machineId, scope: 'security' as const,
      plan: createMachineSetupEffectPlan({
        basis: { kind: 'updates', machineId, scope: 'security' }, steps: [], nativeFacts: [],
      }),
    });
    const input = {
      homeId: 'server-1', machineId, batches: [[target('first')], [target('second')]],
      failurePolicy: 'collect_outcomes' as const,
    };
    const runId = deriveMachineSetupCombinedRunIdV1({ actionId, homeId: input.homeId, accountId, requestId });
    // The Home boundary supplies the claim; admission still creates the accepted snapshot.
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, state: 'claimed', origin: { kind: 'direct' } });
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage: kit,
      definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      } }),
      prepareWorkspace: async () => ({
        ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
      }),
    });
    const readApprovedOperation = createWorkflowApprovedOperationReader({
      storage: kit, nativeAccountId: accountId, resolveEncryption: async () => ({ witness: currentness }),
    });
    const attempted: string[] = [];
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readApprovedOperation: async request => request.runId
        ? readApprovedOperation({ ...request, runId: request.runId }) : null,
      // Only the native update transport and its terminal observation are simulated.
      machineSetupUpdatesApply: async ({ input }) => {
        attempted.push(input.machineId);
        return { status: 'accepted', operationId: `native-${input.machineId}`, machineId: input.machineId };
      },
    });
    const coordinate = workflowDaemonProcess({
      storage: kit, directory, action: {
        executor,
        buildContext: async execution => ({
          ...buildWorkflowActionContext(execution), serverId: input.homeId, serverIdentityId: input.homeId, runtimeAccountId: accountId,
        }),
        observeRun: async () => { throw new Error('Updates must observe their native operation'); },
        observeOperation: async ({ machineId, operationId }) => ActionOperationSnapshotV1Schema.parse({
          version: 1, title: 'Apply updates', actionId: 'machines.setup.updates.apply', operationId, revision: 2,
          scope: { accountId, machineId }, requestId: operationId, createdAt: 1, startedAt: 1, settledAt: 2,
          cancellation: 'supported',
          ...(firstFails && machineId === 'first'
            ? { state: 'failed', error: { errorCode: 'native_failed', error: 'Native update failed' } }
            : { state: 'succeeded', result: { operationId } }),
        }),
      },
    });
    const rollout = createMachineUpdatesRolloutActionDeps({
      orchestrationDirectory: directory, startCombined: owner.startCombined,
      waitForRun: async request => {
        const acceptedEnvelope = kit.acceptedEnvelope();
        if (!acceptedEnvelope) throw new Error('missing_rollout_admission');
        await coordinate({ runId, attempt: 0, expectedRevision: kit.run().revision,
          accountCurrentness: currentness, acceptedEnvelope });
        return owner.waitCombined(request);
      },
    });
    const outcome = await rollout.machineSetupUpdatesRollout!({ input, context: {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      callerPermissionMode: 'yolo', actionRequestId: requestId, serverId: input.homeId, runtimeAccountId: accountId,
      approvedActionReplay: { artifactId: 'rollout-review' }, presentUserApproval: {
        artifactId: 'rollout-review', actionId, requestId, decidingAccountId: accountId,
        inputDigest: computeActionInputApprovalDigestV1(actionId, input),
      },
      operationAcceptance: { actionId, operationId: 'rollout-operation', accept: () => {} },
    } });
    expect(attempted).toEqual(['first', 'second']);
    expect(rowFor(kit, 'update-1-0')).toMatchObject({ lifecycle: 'completed' });
    const first = rowFor(kit, 'update-0-0')!;
    if (firstFails) {
      expect(first.lifecycle).toBe('failed');
      expect(openRowProgress(kit, first).reason).toMatchObject({ code: 'native_failed' });
      expect(outcome).toMatchObject({ ok: false, errorCode: 'machine_setup_child_failed', details: { runId } });
    } else {
      expect(first.lifecycle).toBe('completed');
      expect(outcome).toEqual({ operationId: 'rollout-operation', runId });
    }
  });

  it.skipIf(process.platform === 'win32').each(['direct', 'nonce', 'foreign_nonce', 'hosted', 'hosted_incomplete', 'hosted_window_only', 'hosted_runner_alive', 'hosted_foreign_nonce', 'hosted_miswired', 'windows', 'windows_incomplete', 'windows_foreign_nonce', 'windows_miswired'] as const)('requires exact retired launch custody before failing an Agent leaf (%s)', async transport => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const runId = '71717171-7171-4171-8171-717171717171';
    const directory = await projectDirectory();
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    const wrappers = new Map<SessionTrackingKey, TrackedSession>();
    const awaiters = new Map<SessionTrackingKey, (session: TrackedSession) => void>();
    const resolvers = new Map<SessionTrackingKey, (result: SpawnSessionResult) => void>();
    const timeouts = new Map<SessionTrackingKey, NodeJS.Timeout>();
    const resources = new Map<SessionTrackingKey, () => void | Promise<void>>();
    const attaches = new Map<SessionTrackingKey, () => Promise<void>>();
    const onChildExited = createOnChildExited({ trackedSessionsByKey: wrappers,
      spawnResourceCleanupByKey: resources, sessionAttachCleanupByKey: attaches,
      getApiMachineForSessions: () => null, removeSessionMarkerFn: async () => {} });
    // Replace only OS launch. The real spawn, retirement, Session creator,
    // coordinator/fact writer, Stop Action and recovery reader stay composed.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: directory,
    });
    const wrapperPid = child.pid!;
    const runner = transport === 'hosted_runner_alive' ? spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true, stdio: 'ignore', cwd: directory,
    }) : null;
    nativeLaunchBoundary.child = child;
    nativeLaunchBoundary.cancel = createExactWindowsProcessCancellation({ pid: wrapperPid,
      processStartTimeMs: 1, processCommandHash: hashProcessCommand('scratch-windows-runner'),
      readProcessIdentityByPidFn: async pid => isPidPresent(pid)
        ? { pid, processStartTimeMs: 1, command: 'scratch-windows-runner' } : null,
      isPidAliveFn: isPidPresent,
      terminateProcessTreeFn: async ({ pid }) => {
        if (transport === 'windows_incomplete') return;
        const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
        process.kill(-pid, 'SIGTERM');
        await exited;
      } });
    const entrypoint = join(directory, 'index.mjs');
    await writeFile(entrypoint, 'export {};\n');
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', entrypoint);
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_RUNTIME', 'node');
    vi.spyOn(cliSpawn, 'spawnHappyCLI').mockReturnValue(child);
    const realReadFile = fsPromises.readFile;
    vi.spyOn(fsPromises, 'readFile').mockImplementation((path, options) => path === '/proc/self/cgroup'
      ? Promise.resolve('0::/\n') : realReadFile(path, options));
    const lifecycle = createSpawnLifecycleCallbacks({ connectedServicesBindingsRaw: null, catalogAgentId: null,
      materializationKey: 'failed-launch', hasConnectedServiceAuth: () => false,
      getSpawnResourceCleanupOnExit: () => null, onSpawnResourceCleanupArmed: () => {}, spawnResourceCleanupByKey: resources,
      getSessionAttachCleanup: () => null, setSessionAttachCleanup: () => {}, sessionAttachCleanupByKey: attaches,
      persistAcceptedSpawnMarker: async tracked => {
        // The external marker/readiness callback settles after registration.
        await Promise.resolve();
        tracked.spawnStartupReadinessFailure = { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'startup rejected' };
        resolvers.get(tracked.trackingKey)!(tracked.spawnStartupReadinessFailure);
      } });
    let launchResponse: SpawnSessionResult | undefined;
    sessionReadiness.start = async raw => {
      if (!raw || typeof raw !== 'object' || !('spawnNonce' in raw) || typeof raw.spawnNonce !== 'string') throw new Error('missing_launch_identity');
      const result = transport.startsWith('hosted') ? await waitForTerminalHostedSessionWebhook({
        pid: wrapperPid, label: 'tmux', normalizedExistingSessionId: '', effectiveResume: '', directoryCreated: false,
        trackedSpawnOptions: { directory, spawnNonce: raw.spawnNonce }, trackedSessionFields: { tmuxSessionId: 'fixture-owned-host' },
        trackedSessionsByKey: wrappers, spawnAwaiterByKey: awaiters, spawnResultResolverByKey: resolvers,
        spawnWebhookTimeoutByKey: timeouts, onChildExited, spawnLifecycleCallbacks: lifecycle,
        cleanupSpawnResources: async () => {}, bindCanonicalSession: async () => {}, logDebug: () => {}, warn: () => {},
        // The OS/terminal adapter proves physical retirement of this exact
        // scratch host. A refused disposition deliberately leaves it running.
        cancelOwnedHost: async () => {
          if (transport === 'hosted_incomplete') return false;
          if (transport === 'hosted_window_only') {
            const tmux = new TmuxUtilities('scratch-owned-window');
            // Successful terminal disposition is an OS boundary, not process-exit proof.
            vi.spyOn(tmux, 'executeTmuxCommand').mockImplementation(async argv => {
              if (argv[0] === 'kill-window' || argv[0] === 'list-windows') return { command: argv, returncode: 0, stdout: '', stderr: '' };
              throw new Error('unexpected_os_command');
            });
            return await tmux.killWindow('@777');
          }
          if (runner?.pid) trackedSessionsForProcess(wrappers, wrapperPid)[0]!.sessionRunnerPid = runner.pid;
          const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
          process.kill(-wrapperPid, 'SIGTERM');
          await exited;
          return !isPidPresent(wrapperPid);
        },
      }) : transport.startsWith('windows') ? await spawnWindowsHostedSessionAndWaitForWebhook({
        windowsLaunchMode: 'console', args: [], agentCommand: 'fixture', directory,
        options: { directory, spawnNonce: raw.spawnNonce }, trackedSpawnOptions: { directory, spawnNonce: raw.spawnNonce },
        normalizedExistingSessionId: '', effectiveResume: '', directoryCreated: false, extraEnvForChildWithMessage: {},
        processEnv: { NODE_ENV: 'test', PATH: process.env.PATH }, happyHomeDir: directory,
        trackedSessionsByKey: wrappers, spawnAwaiterByKey: awaiters, spawnResultResolverByKey: resolvers,
        spawnWebhookTimeoutByKey: timeouts, resolveCanonicalTrackedSessionId: () => '', onChildExited,
        spawnLifecycleCallbacks: lifecycle, cleanupSpawnResources: async () => {}, logDebug: () => {}, warn: () => {},
      }) : await spawnRegularProcessAndWaitForWebhook({ args: [], directory,
        options: { directory, spawnNonce: raw.spawnNonce }, trackedSpawnOptions: { directory, spawnNonce: raw.spawnNonce },
        normalizedExistingSessionId: '', effectiveResume: '', directoryCreated: false, extraEnvForChildWithMessage: {},
        processEnv: { NODE_ENV: 'test', PATH: directory, XDG_RUNTIME_DIR: directory, HAPPIER_DAEMON_STARTUP_SOURCE: 'test' },
        runnerLaunchOptions: { runtimeDecision: { runtime: 'node', argvPrefix: [entrypoint] } },
        trackedSessionsByKey: wrappers, spawnAwaiterByKey: awaiters, spawnResultResolverByKey: resolvers,
        spawnWebhookTimeoutByKey: timeouts, resolveCanonicalTrackedSessionId: () => '', onChildExited,
        spawnLifecycleCallbacks: lifecycle, cleanupSpawnResources: async () => {}, logDebug: () => {}, warn: () => {} });
      launchResponse = result;
      if (result.type !== 'error') throw new Error('expected_startup_failure');
      if (transport === 'hosted_incomplete' || transport === 'hosted_window_only' || transport === 'hosted_runner_alive' || transport === 'windows_incomplete') {
        expect(result.errorDetail).toBeUndefined();
        if (transport !== 'hosted_incomplete') expect(result.errorMessage).toBe('startup_retirement_incomplete:process_still_running');
        return SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(result));
      }
      expect(SessionLaunchRetiredV1Schema.parse(result.errorDetail)).toEqual({ kind: 'launch_retired',
        spawnNonce: raw.spawnNonce, wrapperPid });
      if (transport === 'nonce') {
        sessionReadiness.resolveNonce = () => normalizeSpawnSessionNonceResolution({ status: 'error', ...result });
        return { type: 'success', spawnNonce: raw.spawnNonce, sessionIdStatus: 'pending' };
      }
      return SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(
        transport === 'foreign_nonce' || transport === 'hosted_foreign_nonce' || transport === 'windows_foreign_nonce'
          ? { ...result, errorDetail: { ...SessionLaunchRetiredV1Schema.parse(result.errorDetail), spawnNonce: 'another-launch' } }
          : transport === 'hosted_miswired' || transport === 'windows_miswired' ? { ...result, errorDetail: undefined } : result));
    };
    try {
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null }, blocks: [step('launch')] };
      const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
      const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
      const sessionInput = sessionInputBoundary();
      const coordination = workflowDaemonProcess({ storage: kit, sessionInput, directory })({ runId, attempt: 0,
        expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
      if (transport === 'foreign_nonce' || transport === 'hosted_incomplete' || transport === 'hosted_window_only' || transport === 'hosted_runner_alive' || transport === 'hosted_foreign_nonce' || transport === 'hosted_miswired' || transport === 'windows_incomplete' || transport === 'windows_foreign_nonce' || transport === 'windows_miswired') {
        const settlement = await coordination.then(value => ({ value }), (error: unknown) => ({ error }));
        expect(settlement, JSON.stringify(launchResponse)).toMatchObject({ error: { code: 'SPAWN_FAILED' } });
        const unknown = openRowProgress(kit, rowFor(kit, 'launch')!);
        expect(rowFor(kit, 'launch')!.lifecycle).not.toBe('failed');
        const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId,
          actionExecutor: { execute: async () => { throw new Error('must_not_launch_or_observe_an_input'); } } });
        expect(await observe({ progress: unknown, terminalParent: true, cancellationRequested: true }))
          .toEqual({ kind: 'unresolved', code: 'action_operation_observation_unavailable' });
        const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
          definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
          resolveEncryption: async () => ({ kind: 'available', witness: currentness }) });
        await owner.execute({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: kit.run().revision },
          context: { surface: 'ui', authority: 'present_user' } });
        await createWorkflowRunRecoveryReader({ accountId, machineId,
          storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
            ? { candidates: [{ run: kit.run(), parentAttempt: 0 }] } : kit.execute(operation, options) },
          resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }), reconcileInvocation: observe })('reconnect');
        expect(kit.run().workflowCustodyState).not.toBe('settled');
        expect(wrappers.size).toBe(transport === 'hosted_incomplete' || transport === 'hosted_window_only' || transport === 'hosted_runner_alive' || transport === 'windows_incomplete' ? 1 : 0);
        expect(isPidPresent(wrapperPid)).toBe(transport === 'hosted_incomplete' || transport === 'hosted_window_only' || transport === 'windows_incomplete');
        if (runner?.pid) expect(isPidPresent(runner.pid)).toBe(true);
        expect(sessionInput.enqueue).not.toHaveBeenCalled();
        return;
      }
      const outcome = await coordination;
      expect(outcome, JSON.stringify({ outcome, launchResponse }))
        .toMatchObject({ state: 'interrupted' });
      const launch = rowFor(kit, 'launch')!;
      expect(launch.lifecycle).toBe('failed');
      expect(openRowProgress(kit, launch)).toMatchObject({ reason: { code: 'SPAWN_FAILED' } });
      expect(wrappers.size).toBe(0);
      expect(isPidPresent(wrapperPid)).toBe(false);
      expect(sessionInput.enqueue).not.toHaveBeenCalled();
      const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
        definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: currentness }) });
      await owner.execute({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: kit.run().revision },
        context: { surface: 'ui', authority: 'present_user' } });
      const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId,
        actionExecutor: { execute: async () => { throw new Error('must_not_launch_or_observe_an_input'); } } });
      await createWorkflowRunRecoveryReader({ accountId, machineId,
        storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
          ? { candidates: [{ run: kit.run(), parentAttempt: 0 }] } : kit.execute(operation, options) },
        resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }), reconcileInvocation: observe })('reconnect');
      expect(kit.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
      expect(wrappers.size).toBe(0);
      const { execution: _execution, ...unknown } = openRowProgress(kit, launch);
      expect(await observe({ progress: unknown, terminalParent: true, cancellationRequested: true }))
        .toEqual({ kind: 'unresolved', code: 'workflow_execution_correspondence_missing' });
    } finally {
      nativeLaunchBoundary.child = null;
      nativeLaunchBoundary.cancel = null;
      if (isPidPresent(wrapperPid)) {
        process.kill(-wrapperPid, 'SIGKILL');
        await new Promise<void>(resolve => child.once('exit', () => resolve()));
      }
      if (runner?.pid && isPidPresent(runner.pid)) {
        process.kill(-runner.pid, 'SIGKILL');
        await new Promise<void>(resolve => runner.once('exit', () => resolve()));
      }
      for (const timeout of timeouts.values()) clearTimeout(timeout);
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  });
  it.each([
    { label: 'R31 authored controls with current owner metadata', freshThird: false, catalog: false, appliedMode: null, succeeds: true, nativeMetadata: true },
    { label: 'R36b explicit effort on all three steps', freshThird: false, catalog: false, appliedMode: null, succeeds: true, nativeMetadata: true, effort: 'low' as const },
    { label: 'R36b incompatible retained effort', freshThird: false, catalog: false, appliedMode: null, succeeds: false, nativeMetadata: true, effort: 'low' as const, retainedEffort: 'high' },
    { label: 'R36b mis-wired retained reader', freshThird: false, catalog: false, appliedMode: null, succeeds: false, nativeMetadata: true, effort: 'low' as const, miswireReader: true },
    { label: 'native fresh third', freshThird: true, catalog: false, appliedMode: null, succeeds: true },
    { label: 'fresh Session at the end', freshThird: true, thirdAtEnd: true, catalog: false, appliedMode: null, succeeds: true },
    { label: 'concrete default applied', freshThird: false, catalog: true, appliedMode: 'default', succeeds: true },
    { label: 'concrete default not applied', freshThird: false, catalog: true, appliedMode: null, succeeds: false },
    { label: 'different concrete mode applied', freshThird: false, catalog: true, appliedMode: 'plan', succeeds: false },
    { label: 'no mode chosen, Agent reports its own', freshThird: false, catalog: true, appliedMode: 'plan', succeeds: true, chosenMode: null },
    { label: 'second step chooses another mode', freshThird: false, catalog: true, appliedMode: 'default', succeeds: false, chosenMode: null, secondMode: 'plan' },
    { label: 'only the first step chose a mode', freshThird: false, catalog: true, appliedMode: 'plan', succeeds: false, chosenMode: null, firstMode: 'plan' },
  ])('continues three Agent steps only with a compatible default mode ($label)', async ({ freshThird, thirdAtEnd, catalog, appliedMode, succeeds, nativeMetadata, effort, retainedEffort, miswireReader, chosenMode = 'default', firstMode, secondMode }) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const runId = '15151515-1515-4515-8515-151515151515';
    const directory = await projectDirectory();
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/claude-subscription': { source: 'connected' as const, selection: 'profile' as const,
        profileId: nativeMetadata ? 'beee2181-b6ad-463c-8c96-5922f24555cd' : 'profile-1' },
      'happier.agent.claude/anthropic': { source: 'native' as const },
    } };
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: nativeMetadata ? { acpSessionModeId: 'default', agentTarget, modelSelection: { v: 1, ref: {
          agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'claude-haiku-4-5',
        }, updatedAt: 1791761380474 } } : { agentTarget, acpSessionModeId: chosenMode, connectedServices },
      blocks: [step('one', { name: 'One', ...(firstMode ? { execution: { acpSessionModeId: firstMode } } : nativeMetadata ? { execution: { connectedServices,
          ...(effort ? { agentTarget, sessionConfigOptionOverrides: { v: 1 as const, updatedAt: 0, overrides: { reasoning_effort: { value: effort, updatedAt: 0 } } } } : {}) } } : {}) }),
        step('two', { name: 'Two', ...(secondMode ? { execution: { acpSessionModeId: secondMode } } : nativeMetadata ? { execution: { connectedServices,
          ...(effort ? { agentTarget, sessionConfigOptionOverrides: { v: 1 as const, updatedAt: 0, overrides: { reasoning_effort: { value: effort, updatedAt: 0 } } } } : {}) } } : {}) }),
        step('three', { name: 'Name', ...(freshThird ? { execution: { conversation: { kind: 'fresh' } } }
          : nativeMetadata ? { execution: { connectedServices,
            ...(effort ? { agentTarget, sessionConfigOptionOverrides: { v: 1 as const, updatedAt: 0, overrides: { reasoning_effort: { value: effort, updatedAt: 0 } } } } : {}) } } : {}) })],
    };
    const runDefinition = thirdAtEnd
      ? { ...definition, blocks: definition.blocks.slice(0, -1), alwaysAtEnd: definition.blocks.slice(-1) }
      : definition;
    // R31's saved-source.json pins the authored Haiku/profile choices above.
    // R37b's private child was deleted before diagnosis. Exercise the actual
    // native metadata producer below rather than reconstructing its controls.
    // Native process launch and Home HTTP are the only substituted boundaries.
    // Native Claude publishes no applied ACP mode. A concrete default in an
    // authenticated Agent mode catalog must instead match applied mode evidence.
    const titles = new Map<string, string>();
    sessionReadiness.start = async raw => {
      const request = raw as { initialTitle?: string; agentModeId?: string; connectedServices?: unknown; sessionConfigOptionOverrides?: unknown };
      const id = `fresh-${freshSessionRecords.size + 1}`;
      titles.set(id, request.initialTitle ?? '');
      const launchConfig = request.sessionConfigOptionOverrides === undefined ? undefined
        : AcpConfigOptionOverridesV1Schema.parse(request.sessionConfigOptionOverrides);
      if (effort) expect(launchConfig?.overrides.reasoning_effort?.value).toBe(effort);
      const retainedConfig = retainedEffort && launchConfig ? { ...launchConfig,
        overrides: { ...launchConfig.overrides, reasoning_effort: { value: retainedEffort, updatedAt: 2 } } } : launchConfig;
      const runtimeDescriptorV1 = { v: 1 as const, agentId: 'claude', agent: {} };
      const launch = nativeMetadata ? await resolveSpawnChildEnvironment({
        options: { directory, runtimeDescriptorV1,
          connectedServices: ConnectedServiceBindingsV2IngressSchema.parse(request.connectedServices),
          ...(retainedConfig ? { sessionConfigOptionOverrides: retainedConfig } : {}) },
        processEnv: { NODE_ENV: 'test' }, profileEnvironmentVariables: {}, daemonSpawnHooks: null,
        logDebug() {}, logInfo() {}, logWarn() {},
      }) : null;
      if (launch && !launch.ok) throw new Error(launch.errorMessage);
      const captured = launch?.ok ? captureSessionLaunchControlMetadata({ processEnvironment: {
        ...buildSpawnChildProcessEnv({ processEnv: { NODE_ENV: 'test' }, extraEnv: launch.extraEnvForChild }),
        NODE_ENV: 'test',
      } }) : null;
      if (nativeMetadata) expect(captured?.sessionConfigOptionOverrides).toEqual(retainedConfig ?? null);
      // Exercise the actual fresh native Session producer, rather than placing
      // the expected retained intent directly into a hand-written HTTP record.
      const produced = captured ? createSessionMetadata({
        flavor: 'claude', machineId, directory, startedBy: 'daemon',
        permissionMode: 'default', runtimeDescriptorV1,
        launchControlMetadata: captured,
      }).metadata : null;
      const published = { ...buildCommittedLaunchMetadata({ options: SpawnDaemonSessionRequestSchema.parse(raw), directory, accountSettings: {},
        agentModeId: request.agentModeId }),
        ...(produced ?? { path: directory, machineId, permissionMode: 'default',
        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} }, connectedServices: request.connectedServices,
        ...(retainedConfig ? { sessionConfigOptionOverridesV1: retainedConfig } : {}) }),
        ...(catalog ? { sessionModesV2: { v: 2, agentId: 'claude', updatedAt: 1, currentModeId: appliedMode,
          availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }],
        } } : {}),
      };
      const owner = nativeMetadata ? createSessionOwnerMetadataV1({ metadata: published }) : null;
      if (owner && !owner.ok) throw new Error(`native_metadata_fixture_invalid:${owner.unsupportedFields.join(',')}`);
      freshSessionRecords.set(id, createSessionRecordFixture({ id, active: true, encryptionMode: 'plain', machineId,
        origin: { kind: 'run_step', runId }, workDepth: 1,
        ...(owner?.ok ? { metadataLayoutVersion: 1, share: null,
          ownerMetadata: { t: 'plain' as const, v: owner.ownerMetadata } } : {}),
        metadata: JSON.stringify(nativeMetadata ? projectSessionSharedMetadataV1({ metadata: published }) : published),
      }));
      return { type: 'success', sessionId: id, sessionCreationOutcome: {
        disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
      } };
    };
    const destinations: string[] = [];
    const sessionInput = sessionInputBoundary();
    sessionInput.observe.mockImplementation(async request => {
      await request.onInputMaterialized?.(Date.now());
      destinations.push(request.sessionId);
      return { ok: true, sessionId: request.sessionId, localId: request.localId,
        result: { kind: 'final_text', text: `QA_FIN28_${request.localId.toUpperCase()}` } };
    });
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition: runDefinition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const result = await workflowDaemonProcess({ storage: kit, sessionInput, directory, readActualConversation: !miswireReader })({
      runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope,
    });
    if (!succeeds) {
      expect(result).toMatchObject({ state: 'interrupted' });
      expect(destinations).toEqual(['fresh-1']);
      expect(rowFor(kit, 'two')?.lifecycle).toBe('failed');
      if (miswireReader) {
        expect(openRowProgress(kit, rowFor(kit, 'two')!)).toMatchObject({ reason: { code: 'workflow_conversation_unavailable' } });
        expect(rowFor(kit, 'three')).toBeUndefined();
        return;
      }
      expect(openRowProgress(kit, rowFor(kit, 'two')!)).toMatchObject({
        reason: { code: 'workflow_conversation_unavailable', details: { reason: retainedEffort ? 'sessionConfigOptionOverrides' : 'acpSessionModeId',
          expected: retainedEffort ? { kind: 'object', ids: ['reasoning_effort'] } : firstMode ? { kind: 'null' } : { kind: 'string', ids: [secondMode ?? 'default'] },
          ...(firstMode || secondMode ? { observed: { kind: 'string', ids: [appliedMode] } } : {}) } },
      });
      expect(rowFor(kit, 'three')).toBeUndefined();
      return;
    }
    expect(result, JSON.stringify(kit.rows().map(row => openRowProgress(kit, row.index)))).toMatchObject({ state: 'succeeded' });
    expect(destinations).toEqual(freshThird ? ['fresh-1', 'fresh-1', 'fresh-2'] : ['fresh-1', 'fresh-1', 'fresh-1']);
    expect(openRowProgress(kit, rowFor(kit, 'one')!).result).toBe('QA_FIN28_ONE');
    expect(openRowProgress(kit, rowFor(kit, 'two')!).result).toBe('QA_FIN28_TWO');
    expect(openRowProgress(kit, rowFor(kit, 'three')!).result).toBe('QA_FIN28_THREE');
    expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled', attentionRequired: false });
    expect(titles.get(freshThird ? 'fresh-2' : 'fresh-1')).toBe(freshThird ? '3 · Name' : '1 · One');
  });

  it('launches a Session step with the workflow\'s connected account, saved secret and New Session choices', async () => {
    const runId = '15151515-1515-4515-8515-151515151517';
    const directory = await projectDirectory();
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work-account' },
    } };
    const secretReferenceOverlay = { v: 1 as const, bindings: { OPENAI_API_KEY: { ref: 'happier:shared-secret:v1:shared-1', revision: 7 } } };
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: { agentTarget, connectedServices, secretReferenceOverlay, memoryEnabled: false },
      blocks: [step('one', { execution: { conversation: { kind: 'fresh' }, title: 'Nightly review' } })],
    };
    const spawns: unknown[] = [];
    sessionReadiness.start = async raw => {
      spawns.push(raw);
      return { type: 'success', sessionId: 'fresh-choices', sessionCreationOutcome: {
        disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
    };
    const sessionInput = sessionInputBoundary();
    sessionInput.observe.mockImplementation(async request => {
      await request.onInputMaterialized?.(Date.now());
      return { ok: true, sessionId: request.sessionId, localId: request.localId, result: { kind: 'final_text', text: 'done' } };
    });
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    await workflowDaemonProcess({ storage: kit, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope,
    });
    expect(spawns.map(raw => SpawnDaemonSessionRequestSchema.parse(raw))).toEqual([expect.objectContaining({
      connectedServices, secretReferenceOverlay, memoryEnabled: false, initialTitle: 'Nightly review',
    })]);
  });

  it.each(['native', 'legacy', 'selected_profile'] as const)(
    'continues two explicit no-profile Session leaves against %s persisted metadata', async shape => {
      const runId = '15151515-1515-4515-8515-151515151516';
      const directory = await projectDirectory();
      const connectedServices = { v: 2 as const, bindingsByServiceId: {
        'happier.agent.claude/anthropic': { source: 'native' as const },
      } };
      const definition: WorkflowDefinitionV1 = {
        version: 1, inputs: [], defaults: { agentTarget, connectedServices },
        blocks: [step('one', { execution: { profileId: null } }), step('two', { execution: { profileId: null } })],
      };
      sessionReadiness.start = async raw => {
        const spawn = SpawnDaemonSessionRequestSchema.parse(raw);
        const runtimeDescriptorV1 = { v: 1 as const, agentId: 'claude', agent: {} };
        const launch = await resolveSpawnChildEnvironment({
          options: { directory, runtimeDescriptorV1,
            connectedServices: ConnectedServiceBindingsV2IngressSchema.parse(spawn.connectedServices) },
          processEnv: { NODE_ENV: 'test' }, profileEnvironmentVariables: {}, daemonSpawnHooks: null,
          logDebug() {}, logInfo() {}, logWarn() {},
        });
        if (!launch.ok) throw new Error(launch.errorMessage);
        // Native startup actually omits the profile field for no-profile launches.
        const produced = createSessionMetadata({ flavor: 'claude', machineId, directory, startedBy: 'daemon',
          permissionMode: 'default', runtimeDescriptorV1,
          launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment:
            { NODE_ENV: 'test', ...buildSpawnChildProcessEnv({ processEnv: { NODE_ENV: 'test' }, extraEnv: launch.extraEnvForChild }) } }),
        }).metadata;
        expect(produced.profileId).toBeUndefined();
        // Historical Sessions predate launch-control/profile fields. Keep the
        // raw stored vector, rather than upgrading it with today's producer.
        const legacy = { path: directory, machineId, flavor: 'claude', permissionMode: 'default', runtimeDescriptorV1, connectedServices };
        const published = { ...buildCommittedLaunchMetadata({ options: spawn, directory, accountSettings: {} }),
          ...(shape === 'legacy' ? legacy : produced),
          ...(shape === 'selected_profile' ? { profileId: 'another-profile' } : {}) };
        const owner = createSessionOwnerMetadataV1({ metadata: published });
        if (!owner.ok) throw new Error(`profile_fixture_invalid:${owner.unsupportedFields.join(',')}`);
        freshSessionRecords.set('fresh-no-profile', createSessionRecordFixture({ id: 'fresh-no-profile', active: true,
          encryptionMode: 'plain', machineId, origin: { kind: 'run_step', runId }, workDepth: 1,
          ...(shape === 'legacy' ? {} : { metadataLayoutVersion: 1, share: null,
            ownerMetadata: { t: 'plain' as const, v: owner.ownerMetadata } }),
          metadata: JSON.stringify(shape === 'legacy' ? published : projectSessionSharedMetadataV1({ metadata: published })),
        }));
        return { type: 'success', sessionId: 'fresh-no-profile', sessionCreationOutcome: {
          disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
        } };
      };
      const destinations: string[] = [];
      const sessionInput = sessionInputBoundary();
      sessionInput.observe.mockImplementation(async request => {
        await request.onInputMaterialized?.(Date.now());
        destinations.push(request.sessionId);
        return { ok: true, sessionId: request.sessionId, localId: request.localId,
          result: { kind: 'final_text', text: request.localId } };
      });
      const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
      const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
      const result = await workflowDaemonProcess({ storage: kit, sessionInput, directory, readActualConversation: true })({
        runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope,
      });
      if (shape === 'selected_profile') {
        expect(result).toMatchObject({ state: 'interrupted' });
        expect(destinations).toEqual(['fresh-no-profile']);
        expect(openRowProgress(kit, rowFor(kit, 'two')!)).toMatchObject({ reason: {
          code: 'workflow_conversation_unavailable', details: { reason: 'profileId',
            expected: { kind: 'null' }, observed: { kind: 'string', ids: ['another-profile'] } },
        } });
      } else {
        expect(result, JSON.stringify(kit.rows().map(row => openRowProgress(kit, row.index)))).toMatchObject({ state: 'succeeded' });
        expect(destinations).toEqual(['fresh-no-profile', 'fresh-no-profile']);
        expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
      }
    });

  it.each(['succeeded', 'failed', 'cancelled', 'native_unknown', 'uncertain_sibling'] as const)(
    'recovers the accepted Setup retry after unavailable observation to its native %s outcome', async scenario => {
    const outcome = scenario === 'uncertain_sibling' ? 'succeeded' : scenario === 'native_unknown' ? 'failed' : scenario;
    const runId = '17171717-1717-4717-8717-171717171719';
    const directory = await projectDirectory();
    const input = { homeId: 'server-1', machineId, targets: [{ homeId: 'server-1', machineId,
      sources: [{ kind: 'direct', setup: {} }], desiredRevision: 0, recipePlans: [] }] };
    getActionSpec('machines.setup.apply').inputSchema.parse(input);
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory,
      definition: { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [{ kind: 'action',
        id: 'setup', actionId: 'machines.setup.apply', input: Object.fromEntries(Object.entries(input)
          .map(([key, value]) => [key, { kind: 'literal', value }])) },
        ...(scenario === 'uncertain_sibling' ? [{ kind: 'action' as const, id: 'next-setup', actionId: 'machines.setup.apply',
          input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal' as const, value }])) }] : []),
      ] } });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    let launches = 0;
    let unavailable = false;
    const operation = (state: 'succeeded' | 'failed' | 'cancelled') => ActionOperationSnapshotV1Schema.parse({
      version: 1, title: 'Apply Setup',
      operationId: launches === 1 ? 'setup-original' : 'setup-retry', revision: 2, actionId: 'machines.setup.apply',
      state, scope: { accountId, machineId }, requestId: 'setup-request', createdAt: 1, startedAt: 1, settledAt: 2,
      cancellation: 'supported', ...(state === 'failed'
        ? { error: { errorCode: launches !== 1 && scenario === 'native_unknown' ? 'outcome_unknown' : 'machine_setup_child_failed',
          error: 'Setup exited with status 23' } }
        : state === 'succeeded' ? { result: { exitCode: 0 } } : {}),
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      // The native Setup transport and operation observation are process boundaries.
      machineSetupApply: async () => { launches++; return { status: 'accepted', operationId:
        launches === 1 ? 'setup-original' : launches === 2 ? 'setup-retry' : 'setup-sibling', machineId }; },
    });
    const action = { executor, buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) => ({
      ...buildWorkflowActionContext(execution), serverId: 'server-1', runtimeAccountId: accountId,
      bypassApprovals: true }),
      observeRun: async () => { throw new Error('Setup must observe its native operation'); },
      observeOperation: async () => {
        if (unavailable || launches === 3) throw new Error('transport_disconnected');
        return operation(launches === 1 ? 'failed' : outcome);
      },
    };
    const coordinate = async (attempt: number) => {
      const coordinator = workflowDaemonProcess({ storage: kit, directory, action });
      if (attempt === 0 || kit.run().state !== 'queued') return coordinator({ runId, attempt,
        expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope });
      // Retry releases the previous claim. Model Home's claim transaction at
      // the HTTP boundary and keep the worker claim decoder/executor real.
      vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        if (!url.endsWith('/v3/automations/runs/claim')) return writeSessionReadiness(url, body);
        await kit.execute({ operation: 'transition', runId, parentAttempt: attempt,
          expectedRevision: kit.run().revision, state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
        return { status: 200, data: AutomationV3WorkerClaimResponseSchema.parse({ run: {
          id: runId, automationId: null, attempt, leaseExpiresAt: Date.now() + 120_000,
          revision: kit.run().revision, recipeKind: 'workflow-v2', triggerRetired: false,
          origin: { kind: 'direct' }, triggerId: null, workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
        }, automation: null, accountCurrentness: currentness }) };
      });
      const claimClient = createAutomationClaimClient({ token: 'token', createPublisherHeader: async () => null });
      const claimed = await claimClient.claimRun({ machineId, scope: 'workflow', leaseDurationMs: 120_000 });
      if (!claimed.run || claimed.automation !== null || !claimed.accountCurrentness) throw new Error('retry_claim_missing');
      let result: Awaited<ReturnType<typeof coordinator>> | undefined;
      await executeClaimedRun({ machineId, claimClient, claimed, heartbeatMs: 60_000, leaseDurationMs: 120_000,
        coordinateWorkflowRun: async claim => { result = await coordinator(claim); return result; } });
      if (!result) throw new Error('retry_was_not_claimed');
      return result;
    };
    expect(await coordinate(0)).toMatchObject({ state: 'interrupted' });
    const original = rowFor(kit, 'setup')!;
    expect(original.lifecycle).toBe('failed');
    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
      definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({ runId,
        credentials: { token: 'token', encryption: null }, machineId, progress,
        getRun: async () => { throw new Error('Setup must not observe an execution Run'); },
        getOperation: async () => ({ kind: 'found', operation: operation('failed') }),
      }),
    });
    const retry = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.retry', context: { surface: 'cli', authority: 'account_automation',
        callerPermissionMode: 'safe-yolo' },
      input: { runId, expectedRevision: kit.run().revision, invocation: { recordId: original.id },
        causalInvocationIds: [original.id], conversation: 'fresh_agent', input: { kind: 'original' } },
    }));
    expect(retry).toMatchObject({ disposition: 'accepted', invocation: { attempt: '1' } });
    unavailable = true;
    const interrupted = await coordinate(1);
    expect(launches).toBe(2);
    expect(openRowProgress(kit, kit.rowById(retry.invocation.id)!.index)).toMatchObject({ execution: {
      kind: 'action', actionRequestId: `${runId}/${original.id}/1`,
      awaitedOperations: [{ operationId: 'setup-retry', machineId }],
    } });
    expect(interrupted).toMatchObject({ state: 'interrupted' });
    expect(kit.run()).toMatchObject({ state: 'interrupted', workflowCustodyState: 'pending' });
    expect(kit.rowById(retry.invocation.id)?.index).toMatchObject({ lifecycle: 'outcome_uncertain', attempt: '1' });
    // Reconstruct the coordinator before native completion is available: it must
    // retain custody and must not dispatch the already submitted attempt again.
    expect(await coordinate(1)).toMatchObject({ state: 'interrupted' });
    unavailable = false;
    const observe = createWorkflowInvocationRecoveryObserver({ credentials: { token: 'token', encryption: null }, machineId,
      actionExecutor: { execute: async () => { throw new Error('must_not_replace_setup'); } },
      nativeActionOperations: { get: async () => ({ kind: 'found', operation: operation(outcome) }),
        wait: async () => ({ kind: 'found', operation: operation(outcome) }),
        cancel: async () => { throw new Error('must_not_cancel_setup'); } },
    });
    await createWorkflowRunRecoveryReader({ accountId, machineId,
      storage: { execute: async (request, options) => request.operation === 'recovery.list'
        ? { candidates: [{ run: kit.run(), parentAttempt: 1 }] } : kit.execute(request, options) },
      resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }), reconcileInvocation: observe,
    })('reconnect');
    if (outcome !== 'succeeded') {
      // The existing recovery owner requires acknowledgement of uncertain prior
      // effects after a failed/stopped native attempt; success alone resolves it.
      expect(kit.rowById(retry.invocation.id)?.index.lifecycle).toBe('needs_attention');
      expect(openRowProgress(kit, kit.rowById(retry.invocation.id)!.index)).toMatchObject({
        uncertainPriorEffects: { activity: 'stopped' }, reason: { code: 'outcome_uncertain' },
      });
      if (outcome === 'failed') expect(openRowProgress(kit, kit.rowById(retry.invocation.id)!.index))
        .toMatchObject({ result: { operation: { state: 'failed', error: { errorCode: scenario === 'native_unknown'
          ? 'outcome_unknown' : 'machine_setup_child_failed' } } } });
      expect(kit.run()).toMatchObject({ state: 'interrupted', workflowCustodyState: 'pending' });
    } else {
      expect(kit.rowById(retry.invocation.id)?.index.lifecycle).toBe('completed');
      const expectedState = scenario === 'uncertain_sibling' ? 'interrupted' : 'succeeded';
      expect(await coordinate(1)).toMatchObject({ state: expectedState });
      expect(kit.run()).toMatchObject({ state: expectedState,
        workflowCustodyState: expectedState === 'interrupted' ? 'pending' : 'settled' });
    }
    if (scenario === 'succeeded') {
      const root = kit.rows().find(row => openRowProgress(kit, row.index).blockKind === 'root')!;
      expect(openRowProgress(kit, root.index)).toMatchObject({ stepProgress: { completed: 1, total: 1,
        destinations: [{ observation: { recordId: retry.invocation.id, attempt: '1', lifecycle: 'completed' } }] } });
    }
    if (scenario === 'uncertain_sibling') {
      expect(kit.rowById(retry.invocation.id)?.index.lifecycle).toBe('completed');
      expect(rowFor(kit, 'next-setup')?.lifecycle).toBe('outcome_uncertain');
    }
    expect(openRowProgress(kit, kit.rowById(original.id)!.index)).toMatchObject({ reason: { code: 'machine_setup_child_failed' },
      result: { operation: { state: 'failed' } } });
    expect(kit.rowById(original.id)?.index.lifecycle).toBe('superseded');
    expect(openRowProgress(kit, kit.rowById(retry.invocation.id)!.index)).toMatchObject({ previousAttemptRecordId: original.id });
    expect(launches).toBe(scenario === 'uncertain_sibling' ? 3 : 2);
  });

  it.each(['workflow', 'test'] as const)('settles a personless %s Action refusal through the accepted context and coordinator', async purpose => {
    const runId = '17171717-1717-4717-8717-171717171718';
    const directory = await projectDirectory();
    const input = {
      discussionId: '41414141-4141-4141-8141-414141414165', localId: '41414141-4141-4141-8141-414141414166',
      content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Workflow output' }] }, mentionedSessionIds: [],
    };
    getActionSpec('discussion.post').inputSchema.parse(input);
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, deliverResult: true,
      definition: { version: 1, ...(purpose === 'test' ? { purpose } : {}), inputs: [], defaults: retainedConversationDefaults(), blocks: [{ kind: 'action',
        id: 'publish', actionId: 'discussion.post', input: Object.fromEntries(Object.entries(input)
          .map(([key, value]) => [key, { kind: 'literal', value }])) }] } });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const requests: unknown[] = [];
    const appends: unknown[] = [];
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      // Artifact persistence and Discussion HTTP are the only replaced effect boundaries.
      approvalsCreate: async ({ request }) => { requests.push(ApprovalRequestV2Schema.parse(request)); return { artifactId: 'must-not-create' }; },
      discussionAction: async request => { appends.push(request); return {}; },
    });
    const result = await workflowDaemonProcess({ storage: kit, directory, action: {
      executor, buildContext: async execution => ({ ...buildWorkflowActionContext(execution),
        defaultSessionId: execution.originSessionId, serverId: 'server-1', runtimeAccountId: accountId }),
      observeRun: async () => { throw new Error('No native Run should start'); },
    } })({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
    expect(result).toMatchObject({ state: 'failed', ...(purpose === 'test' ? { reason: 'workflow_not_set_up' } : {}) });
    const leaf = rowFor(kit, 'publish');
    expect(leaf).toMatchObject({ lifecycle: 'failed' });
    expect(openRowProgress(kit, leaf!)).toMatchObject({ reason: { code: 'approval_requester_unavailable' } });
    expect(requests).toEqual([]);
    expect(appends).toEqual([]);
  });

  it.each(['cause', 'starter', 'autonomous'] as const)('carries the accepted %s through production Workflow wiring to protected machine admission', async cause => {
    const runId = '17171717-1717-4717-8717-171717171717';
    const directory = await projectDirectory();
    const attribution = { requestRef: 'accepted-input', requester: { serverId: 'home', accountId: 'bob' },
      persona: { serverId: 'home', sessionId: 'release-bot' }, origin: null };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory,
      ...(cause === 'cause' ? { actionRequestAttributionV1: attribution } : {}),
      ...(cause === 'starter' ? { authenticatedStarterV1: {
        requestRef: 'authenticated-start', requester: { serverId: 'home', accountId },
      } } : {}),
      definition: { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('work')] } });
    attribution.requester.accountId = 'carol';
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const requests: unknown[] = [];
    const result = await workflowDaemonProcess({ storage: kit, directory, readActualConversation: true,
      machineAdmissionTransport: async request => {
        requests.push(SessionPendingEnqueueByMachineRequestV1Schema.parse(request));
        // The authenticated Machine transport is the genuine boundary. Refuse
        // input here so this admission test never needs a synthetic native turn.
        return { status: 'rejected', code: 'session_input_invalid' };
      },
    })({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
    expect(result).toMatchObject({ state: 'interrupted' });
    expect(requests).toHaveLength(1);
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse(requests[0]);
    if (request.content.t !== 'plain') throw new Error('Expected plain admitted input');
    const content = request.content.v;
    if (!content || typeof content !== 'object' || Array.isArray(content) || !('meta' in content) || !content.meta || typeof content.meta !== 'object'
      || Array.isArray(content.meta)) throw new Error('Expected produced input metadata');
    const input = readSessionInputRequest(content.meta);
    if (input?.v !== 2) throw new Error('Expected protected Workflow input');
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
    const inputAuthority = settleSessionInputRequestV2({ request: input, inputAdmissionReceipt,
      currentSessionPermissionCeiling: 'default' });
    const actual = deriveSessionInputActionRequestAttributionV1({ requestRef: request.localId,
      persona: { serverId: 'home', sessionId }, origin: null, messageRole: 'user', inputAdmissionReceipt, inputAuthority });
    expect(actual).toEqual(cause === 'cause' ? { ...attribution, requester: { serverId: 'home', accountId: 'bob' } }
      : cause === 'starter' ? { requestRef: 'authenticated-start', requester: { serverId: 'home', accountId },
        persona: { serverId: 'home', sessionId }, origin: null }
        : { requestRef: request.localId, requester: null, persona: { serverId: 'home', sessionId }, origin: null });
    if (cause === 'cause') return;
    let stored: ApprovalRequest | null = null;
    let cards = 0;
    let effects = 0;
    const coordinator = createBlockingApprovalCoordinator();
    const danger = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      // Only Artifact persistence, Home I/O and the MCP process are replaced.
      // Input settlement, approval admission, CAS decisions and replay stay real.
      approvalsCreate: async ({ request: proposed }) => { cards++; stored = ApprovalRequestV2Schema.parse(proposed); return { artifactId: 'workflow-starter-approval' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request: next }) => {
        if (!stored) throw new Error('Approval has not been created');
        const transition = decideApprovalRequestTransition(stored, next);
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(next);
        coordinator.notifyApprovalUpdated({ artifactId: 'workflow-starter-approval', request: stored });
        return { ok: true };
      },
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
      approvalsWaitForDecision: async args => {
        const decision = coordinator.waitForDecision(args);
        const settled = await decision;
        return { ...settled, request: ApprovalRequestV2Schema.parse(settled.request) };
      },
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({ accountId, machineId, serverId: 'home',
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId }),
        resolveTarget: async input => input.target ?? null, isAccountCurrent: async () => true,
        resolveCurrentSessionAgentSpawnPolicyV1: async () => DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        listAccountApiTokens: async () => ({ tokens: [] }),
      }),
      mcpServerAction: createMcpServerActionExecuteV1({
        readCatalog: async () => { throw new Error('Unexpected catalog read'); },
        mutate: async () => { throw new Error('Unexpected catalog mutation'); },
        machine: async () => { effects++; return { ok: true, toolCount: 1, durationMs: 1 }; },
      }),
    });
    try {
      const pending = danger.execute('mcp.servers.test', { t: 'byId', serverId: 'configured-mcp', machineId, directory }, {
        surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: accountId,
        // Native/tool ingress supplies an Action invocation id independently of
        // the admitted person's requestRef; keep that boundary fact explicit.
        actionRequestId: `${request.localId}:mcp.servers.test:1`,
        defaultSessionId: sessionId, defaultSessionMachineId: machineId, actionCaller: { kind: 'host' },
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        actionRequestAttributionV1: actual,
      });
      if (cause === 'autonomous') {
        expect(await pending).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
        expect(cards).toBe(0);
      } else {
        expect(await pending).toMatchObject({ ok: true, result: {
          kind: 'approval_request_created', artifactId: 'workflow-starter-approval',
        } });
        expect(cards).toBe(1);
        expect(effects).toBe(0);
        expect(stored).toMatchObject({ executionOriginV1: { actionRequestAttributionV1: {
          requester: { serverId: 'home', accountId }, persona: { serverId: 'home', sessionId },
        } } });
        const approve = () => danger.execute('approval.request.decide', { artifactId: 'workflow-starter-approval', decision: 'approve' },
          { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: accountId });
        expect(await approve()).toMatchObject({ ok: true });
        expect(await approve()).toMatchObject({ ok: true });
        expect(cards).toBe(1);
        expect(effects).toBe(1);
      }
    } finally { coordinator.dispose(); }
  });

  it.each(['a refusal', 'the Home being away'] as const)('settles a step for good before anything reached the Agent only for a fault that stays (%s)', async fault => {
    const runId = '18181818-1818-4818-8818-181818181818';
    const directory = await projectDirectory();
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition: { version: 1, inputs: [],
      defaults: { ...retainedConversationDefaults(), modelSelection: { v: 1, updatedAt: 1, ref: {
        agentTargetKey: `agent:${agentTarget.identity.pluginId}/${agentTarget.identity.localId}`, providerConnectionId: null,
        modelId: 'chosen-model' } } }, blocks: [step('work')] } });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    // From the step's admission on, the Session no longer says which Agent it runs, so the chosen model can't be matched to it.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const sending = rowFor(kit, 'work')?.lifecycle === 'admitting';
      if (sending && fault === 'the Home being away') throw Object.assign(new Error('Home is away'), { code: 'ECONNREFUSED' });
      if (sending) freshSessionRecords.set(sessionId, createSessionRecordFixture({ id: sessionId,
        active: true, encryptionMode: 'plain', machineId, metadata: JSON.stringify({ machineId, path: directory }) }));
      return readSessionReadiness(url);
    });
    const coordinated = workflowDaemonProcess({ storage: kit, directory, readActualConversation: true,
      machineAdmissionTransport: async () => { throw new Error('Nothing may reach the Agent'); },
    })({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
    if (fault === 'the Home being away') {
      // Unsettled: the Run stays claimable and recovery takes it up again.
      await expect(coordinated).rejects.toMatchObject({ code: 'server_unreachable' });
      expect(rowFor(kit, 'work')?.lifecycle).toBe('admitting');
      return;
    }
    const result = await coordinated;
    expect(rowFor(kit, 'work')?.lifecycle).toBe('failed');
    expect(openRowProgress(kit, rowFor(kit, 'work')!).reason).toMatchObject({
      failureCause: { errorCode: 'model_selection_agent_target_unknown' } });
    // The same Run state as after any other failed step.
    expect(result).toMatchObject({ state: 'interrupted' });
  });

  it('settles a successful Run with no selected final output while origin delivery remains unacknowledged', async () => {
    const runId = '10101010-1010-4010-8010-101010101010';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('work')],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, deliverResult: true });
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct', originSessionId: sessionId },
      acceptedEnvelope, originDeliveryAckRevision: 0,
    });
    const sessionInput = sessionInputBoundary();
    const coordinate = workflowDaemonProcess({ storage: kit, sessionInput, directory });

    await expect(coordinate({
      protocol: 'v3', automationId: null, runId, attempt: 0, expectedRevision: 0,
      accountCurrentness: currentness, acceptedSnapshotEnvelope: acceptedEnvelope,
    } as never)).resolves.toMatchObject({ state: 'succeeded' });

    expect(openRowProgress(kit, rowFor(kit, 'work')!).result).toBe('work');
    expect(kit.run()).toMatchObject({
      state: 'succeeded', workflowCustodyState: 'settled',
      originDeliveryAckRevision: 0,
    });
  });

  it.each([
    { mode: 'plain', withdrawn: false, starterRunId: undefined },
    { mode: 'e2ee', withdrawn: false, starterRunId: undefined },
    { mode: 'e2ee', withdrawn: true, starterRunId: undefined },
    { mode: 'plain', withdrawn: false, starterRunId: 'original-guest-starter' },
  ] as const)('returns an approved guest Workflow to its original starter ($mode, withdrawn $withdrawn, Run $starterRunId)', async ({ mode, withdrawn, starterRunId }) => {
    const requesterId = 'guest-account';
    const runId = randomUUID();
    const directory = await projectDirectory();
    const { encryption, admissionCensus, homeId } = await createDirectRunKeyFixture(mode, 1, requesterId);
    const definitionId = randomUUID();
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('work')],
      finalOutput: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] } };
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId: requesterId,
      origin: { kind: 'direct', originSessionId: sessionId }, keyCensus: admissionCensus(runId) });
    const owner = createWorkflowRunActionOwner({ storage: kit,
      resolveAccountId: async () => requesterId,
      definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Guest report' } }) },
      resolveEncryption: async () => encryption,
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    // The App's verified approval replay is this Action owner's input boundary.
    const approved = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      defaultSessionId: sessionId, serverIdentityId: homeId, runtimeAccountId: requesterId,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
      actionRequestAttributionV1: { requestRef: 'original-guest-request', requester: { accountId: requesterId, serverId: homeId },
        persona: { serverId: homeId, sessionId }, origin: null },
      approvedActionReplay: { origin: { surface: 'agent', authority: 'account_automation', accountId: requesterId,
        caller: { kind: 'session', sessionId }, sessionId, ...(starterRunId ? {
          runId: starterRunId,
          sessionInputSource: { via: 'action', sourceSessionId: sessionId, sourceTurnId: 'original-guest-turn',
            requestLocalId: 'original-guest-request' },
        } : {}) } },
    } as const;
    await expect(owner.execute({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      input: { runId, source: { kind: 'saved', definitionId, revision } }, context: approved,
    })).resolves.toMatchObject({ admission: 'created' });
    expect(kit.calls.find(operation => operation.operation === 'admit')).toMatchObject({ origin: { originSessionId: sessionId } });
    const sessionCurrent = !withdrawn;
    await expect(workflowDaemonProcess({ directory, storage: kit, accountId: requesterId, encryption, sessionInput: sessionInputBoundary(),
      credentials: { token: 'guest-session-token', encryption: null },
    })({ runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: encryption.witness,
      acceptedEnvelope: kit.acceptedEnvelope()!,
    })).resolves.toMatchObject({ state: 'succeeded' });

    // The Home storage boundary serves the real committed envelope and honours its admission marker.
    const acknowledgements: number[] = [];
    const offeredRunReturns: unknown[] = [];
    const openGuestSession = () => createWorkflowOriginContextInputPort({ accountId: requesterId, originSessionId: sessionId, machineId,
      resolveEncryption: async () => encryption, isCurrent: async () => sessionCurrent,
      readOriginBinding: async () => sessionCurrent,
      deliverRunReturn: async offer => { offeredRunReturns.push(offer); return 'accepted'; },
      readDispatchFact: async () => 'not_dispatched', onDispatchedInput: () => undefined, onError: error => { throw error; },
      storage: { execute: async operation => {
        if (operation.operation === 'delivery.pull') {
          expect(operation.originSessionId).toBe(sessionId);
          const run = kit.run();
          const ack = acknowledgements.at(-1) ?? run.originDeliveryAckRevision;
          return { runs: ack !== null && ack < run.revision
            ? [{ run: { ...run, originDeliveryAckRevision: ack }, acceptedEnvelope: kit.acceptedEnvelope(), resultEnvelope: kit.resultEnvelope() }]
            : [], nextCursor: null };
        }
        if (operation.operation === 'delivery.ack') {
          expect(sessionCurrent).toBe(true);
          expect(operation.runId).toBe(runId);
          const revision = Number(operation.revision);
          acknowledgements.push(revision);
          return { acknowledgedRevision: revision };
        }
        return await kit.execute(operation);
      } },
    });
    const signal = new AbortController().signal;
    const port = openGuestSession();
    if (withdrawn) {
      expect(await port.take(signal)).toBeNull();
      expect(await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 })).toEqual([]);
      expect(acknowledgements).toEqual([]);
      await expect(owner.execute({ actionId: WORKFLOW_RUN_GET_ACTION_ID_V1, input: { runId }, context: approved }))
        .resolves.toMatchObject({ run: { state: 'succeeded' }, result: 'work' });
      return;
    }
    if (starterRunId) {
      expect(await port.take(signal)).toBeNull();
      expect(offeredRunReturns).toMatchObject([{ starter: { kind: 'execution_run', sessionId, runId: starterRunId,
        requestLocalId: 'original-guest-request' },
        actionRequestAttributionV1: { requester: { accountId: requesterId } },
        update: { workerId: runId, ownerState: 'succeeded' } }]);
      expect(acknowledgements).toEqual([kit.run().revision]);
      expect(await openGuestSession().take(signal)).toBeNull();
      expect(offeredRunReturns).toHaveLength(1);
      return;
    }
    expect(await port.take(signal)).toMatchObject({ kind: 'worker_update', update: { workerId: runId, ownerState: 'succeeded' } });
    const reports = await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 });
    expect(reports).toHaveLength(1);
    expect(acknowledgements).toEqual([]);
    reports[0]!.acknowledgeAccepted();
    expect(await port.take(signal)).toBeNull();
    expect(acknowledgements).toEqual([kit.run().revision]);
    expect(await openGuestSession().take(signal)).toBeNull();
  });

  it.each<{
    expectedState: 'paused' | 'interrupted';
    outcomes: Readonly<Record<string, LeafOutcome>>;
    pauseAfter: string | null;
  }>([
    { expectedState: 'paused', outcomes: {}, pauseAfter: 'first' },
    { expectedState: 'interrupted', outcomes: { first: 'failed' }, pauseAfter: null },
  ])('preserves recoverable custody after a $expectedState parent commit with origin delivery enabled', async ({ expectedState, outcomes, pauseAfter }) => {
    const runId = expectedState === 'paused'
      ? '13131313-1313-4313-8313-131313131313'
      : '14141414-1414-4414-8414-141414141414';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [step('first'), step('must-not-run')],
      finalOutput: { kind: 'result', producer: { blockId: 'must-not-run', scope: { kind: 'current' } }, path: [] },
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, deliverResult: true });
    const kit = createWorkflowRunStorageTestkit({
      runId,
      machineId,
      origin: { kind: 'direct', originSessionId: sessionId },
      acceptedEnvelope,
      originDeliveryAckRevision: 0,
    });
    const sessionInput = sessionInputBoundary(outcomes, {
      onObserve: async (label) => {
        if (label === pauseAfter) kit.requestControl('pause_requested');
      },
    });
    const coordinate = workflowDaemonProcess({ storage: kit, sessionInput, directory });

    const coordinated = await coordinate({
      runId,
      attempt: 0,
      expectedRevision: 0,
      accountCurrentness: currentness,
      acceptedEnvelope,
    } as never);
    expect(coordinated, JSON.stringify({ observedInputs: sessionInput.observe.mock.calls.map(([request]) => request.localId) }))
      .toMatchObject({ state: expectedState });

    if (expectedState === 'interrupted') {
      expect(openRowProgress(kit, rowFor(kit, 'first')!).reason).toEqual({
        code: 'session_input_failed', message: 'Provider rejected the required step input',
      });
      expect(rowFor(kit, 'must-not-run')).toBeUndefined();
    }
    expect(kit.run()).toMatchObject({
      state: expectedState,
      workflowCustodyState: 'pending',
      originDeliveryAckRevision: 0,
    });
  });

  it('keeps an admitted Session input through a transient heartbeat error and subsequent confirmed renewal', async () => {
    const directory = await projectDirectory();
    vi.useFakeTimers();
    let finish = () => {};
    try {
      const runId = '12121212-1212-4212-8212-121212121212';
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('active')] };
      const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' },
        acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }) });
      let observationStarted = () => {};
      const started = new Promise<void>(resolve => { observationStarted = resolve; });
      const resultReady = new Promise<void>(resolve => { finish = resolve; });
      const sessionInput = sessionInputBoundary();
      let inputSignal: AbortSignal | undefined;
      sessionInput.observe.mockImplementationOnce(async request => {
        inputSignal = request.signal;
        observationStarted();
        await resultReady;
        return { ok: true, sessionId, localId: request.localId, result: { kind: 'final_text', text: 'completed after renewal' } };
      });
      let renewals = 0;
      let renewedAfterFailure = false;
      const running = executeClaimedRun({ machineId, heartbeatMs: 1_000, leaseDurationMs: 30_000,
        claimClient: { heartbeatRun: async () => {
          if (++renewals === 2) throw Object.assign(new Error('lost heartbeat response'), { code: 'ECONNABORTED' });
          if (renewals > 2) renewedAfterFailure = true;
          return Date.now() + 30_000;
        }, failRun: async () => { throw new Error('An admitted direct Run cannot be failed through Automation settlement'); } },
        coordinateWorkflowRun: workflowDaemonProcess({ storage: kit, sessionInput, directory }),
        claimed: { protocol: 'v3', automation: null, accountCurrentness: currentness,
          run: { id: runId, automationId: null, attempt: 0, leaseExpiresAt: Date.now() + 30_000, revision: kit.run().revision, origin: { kind: 'direct' },
            workflowAcceptedSnapshotEnvelope: kit.acceptedEnvelope()!, triggerId: null } },
      });
      await started;
      await vi.advanceTimersByTimeAsync(3_000);
      expect(inputSignal?.aborted).toBe(false);
      expect(renewedAfterFailure).toBe(true);
      finish();
      await running;
      expect(kit.run().state).toBe('succeeded');
      expect(sessionInput.enqueue).toHaveBeenCalledOnce();
      expect(sessionInput.cancel).not.toHaveBeenCalled();
    } finally { finish(); vi.useRealTimers(); }
  });

  it.each([
    { entry: 'executor', order: 'before' },
    { entry: 'executor', order: 'after' },
    { entry: 'worker', order: 'before' },
    { entry: 'worker', order: 'after' },
  ] as const)('settles the same Workflow claim through the $entry when renewal is refused $order the terminal answer', async ({ entry, order }) => {
    vi.stubEnv('HAPPIER_AUTOMATION_HEARTBEAT_MS', '10');
    onTestFinished(() => vi.unstubAllEnvs());
    const directory = await projectDirectory();
    const runId = randomUUID();
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('work')],
      finalOutput: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] },
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, deliverResult: true });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId,
      origin: { kind: 'direct', originSessionId: sessionId }, acceptedEnvelope });
    const renewalStarted = Promise.withResolvers<void>();
    const renewalMayReturn = Promise.withResolvers<void>();
    const terminalCommitted = Promise.withResolvers<void>();
    const terminalMayReturn = Promise.withResolvers<void>();
    const noticeStarted = Promise.withResolvers<void>();
    const noticeMayReturn = Promise.withResolvers<void>();
    const coordinated = Promise.withResolvers<void>();
    const recoveryRequests: unknown[] = [];
    const storage: Pick<WorkflowRunStorageTestkit, 'execute'> = {
      execute: async (operation, options) => {
        if (operation.operation === 'recovery.list') {
          if (operation.runId) recoveryRequests.push(operation.runId);
          return { candidates: [] };
        }
        const response = await kit.execute(operation, options);
        if (operation.operation === 'transition' && operation.state === 'succeeded') {
          terminalCommitted.resolve();
          if (order === 'before') await terminalMayReturn.promise;
        }
        return response;
      },
    };
    const dispatch = vi.fn(async () => {
      noticeStarted.resolve();
      await noticeMayReturn.promise;
    });
    const sessionInput = sessionInputBoundary({}, { onObserve: async () => await renewalStarted.promise });
    const coordinate = workflowDaemonProcess({ storage, sessionInput, directory, onCommittedTransition:
      createWorkflowRunCommittedNotificationHandler({ dispatch }) });
    const claimed = AutomationV3WorkerClaimResponseSchema.parse({ run: {
      id: runId, automationId: null, attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision,
      recipeKind: 'workflow-v2', triggerRetired: false, origin: { kind: 'direct' }, triggerId: null,
      workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
    }, automation: null, accountCurrentness: currentness });
    let sentClaim = false;
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (url.endsWith('/v3/automations/worker/assignments')) return { data: { assignments: [],
        settings: { maxActiveRunsPerMachine: 1 } } };
      if (url.endsWith('/v3/automations/worker/run-lifecycle')) return { data: { sources: [] } };
      return await readSessionReadiness(url);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (url.endsWith(`/runs/${runId}/heartbeat`)) {
        renewalStarted.resolve();
        await renewalMayReturn.promise;
        expect(kit.run().state).toBe('succeeded');
        throw Object.assign(new Error('Home refused renewal'), { isAxiosError: true,
          response: { status: 404, data: { error: 'automation_run_not_found_or_not_claimed' } } });
      }
      if (!url.endsWith('/v3/automations/runs/claim')) return await writeSessionReadiness(url, body);
      if (sentClaim) return { data: { run: null, automation: null, accountCurrentness: null } };
      sentClaim = true;
      return { data: claimed };
    });
    const recover = createWorkflowRunRecoveryReader({
      accountId, machineId, storage,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }),
      reconcileInvocation: async () => { throw new Error('A settled Run has no invocation to recover'); },
    });
    const worker = entry === 'worker' ? startConnectedAutomationWorker(startAutomationWorker, {
      token: 'token', credentials: { token: 'token', encryption: null }, machineId,
      coordinateWorkflowRun: async (claim) => {
        const result = await coordinate(claim);
        coordinated.resolve();
        return result;
      },
      recoverWorkflowRuns: async (id, _requester, signal) => { await recover('control', signal, id); },
    }) : undefined;
    let execution: ReturnType<typeof executeClaimedRun> | undefined;
    const flushResponses = () => new Promise<void>(resolve => setImmediate(resolve));
    try {
      if (worker) {
        await worker.refreshAssignments();
        worker.handleServerUpdate({ id: runId, seq: 1, createdAt: 1, body: {
          t: 'automation-run-updated', runId, automationId: null, state: 'queued', scheduledAt: 1,
          startedAt: null, finishedAt: null, updatedAt: 1, machineId: null, targetMachineId: machineId,
        } });
      } else {
        const claimClient = createAutomationClaimClient({ token: 'token', createPublisherHeader: async () => null });
        const payload = await claimClient.claimRun({ machineId, leaseDurationMs: 120_000 });
        if (!payload.run) throw new Error('Expected the direct Run claim');
        execution = executeClaimedRun({ machineId, claimClient, claimed: payload, heartbeatMs: 10,
          leaseDurationMs: 120_000, coordinateWorkflowRun: coordinate });
      }

      await terminalCommitted.promise;
      if (order === 'after') await noticeStarted.promise;
      renewalMayReturn.resolve();
      await flushResponses();
      terminalMayReturn.resolve();
      await noticeStarted.promise;
      noticeMayReturn.resolve();
      if (worker) {
        await coordinated.promise;
        await flushResponses();
      }
      const result = await execution;

      expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
      expect(openWorkflowFinalResultStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'final_result', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(kit.resultEnvelope()!),
      })).toMatchObject({ kind: 'available' });
      expect(sessionInput.enqueue).toHaveBeenCalledOnce();
      expect(sessionInput.cancel).not.toHaveBeenCalled();
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        event: { topic: 'workflow_run_update', runId, updateKind: 'completed' },
      }));
      if (worker) expect(recoveryRequests).toEqual([]);
      else expect(result).toEqual({ custodySettled: true });
    } finally {
      renewalMayReturn.resolve();
      terminalMayReturn.resolve();
      noticeMayReturn.resolve();
      await worker?.stop();
    }
  });

  it('stops Workflow execution when Home refuses renewal before the terminal commit', async () => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('active'), step('must-not-admit')] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const inputStarted = Promise.withResolvers<void>();
    const sessionInput = sessionInputBoundary();
    sessionInput.observe.mockImplementationOnce(async ({ signal }) => {
      inputStarted.resolve();
      if (!signal?.aborted) await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: false, code: 'cancelled' };
    });
    const result = await executeClaimedRun({ machineId, heartbeatMs: 10, leaseDurationMs: 120_000,
      claimClient: { heartbeatRun: async () => {
        await inputStarted.promise;
        expect(kit.run().state).toBe('running');
        throw { response: { status: 404, data: { error: 'automation_run_not_found_or_not_claimed' } } };
      }, failRun: async () => { throw new Error('An admitted direct Run cannot be failed through Automation settlement'); } },
      coordinateWorkflowRun: workflowDaemonProcess({ storage: kit, sessionInput, directory }),
      claimed: { protocol: 'v3', automation: null, accountCurrentness: currentness,
        run: { id: runId, automationId: null, attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision,
          origin: { kind: 'direct' }, workflowAcceptedSnapshotEnvelope: acceptedEnvelope, triggerId: null } },
    });
    expect(result).toEqual({ custodySettled: false });
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['active']);
    expect(kit.calls).not.toContainEqual(expect.objectContaining({ operation: 'transition', state: 'succeeded' }));
  });

  it('propagates a pushed persisted Stop into the exact Session leaf once', async () => {
    const directory = await projectDirectory();
    const workerLifetime = new AbortController();
    try {
      const runId = '12121212-1212-4212-8212-121212121212';
      const definition: WorkflowDefinitionV1 = {
        version: 1, inputs: [], defaults: retainedConversationDefaults(),
        blocks: [step('active'), step('must-not-admit')],
      };
      const kit = createWorkflowRunStorageTestkit({
        runId, machineId, origin: { kind: 'direct' },
        acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
      });
      let observationStarted!: () => void;
      const started = new Promise<void>((resolve) => { observationStarted = resolve; });
      const sessionInput = sessionInputBoundary();
      sessionInput.cancel.mockImplementationOnce(async () => {
        expect(kit.run()).toMatchObject({ workflowCustodyState: 'pending' });
        return { kind: 'turn_cancel_requested' as const };
      });
      sessionInput.observe.mockImplementationOnce(async (request) => {
        observationStarted();
        await new Promise<void>((resolve) => request.signal?.addEventListener('abort', () => resolve(), { once: true }));
        return { ok: false as const, code: 'cancelled' };
      });
      // The stop request has no terminal input result yet; retain exact custody.
      sessionInput.observe.mockImplementationOnce(async () => ({ ok: false as const, code: 'session_input_result_read_failed' }));
      const claimClient = {
        startRun: vi.fn(),
        heartbeatRun: vi.fn(async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs),
        succeedRun: vi.fn(), failRun: vi.fn(),
      };
      const running = executeClaimedRun({
        machineId, claimClient, signal: workerLifetime.signal,
        heartbeatMs: 1_000, leaseDurationMs: 120_000,
        coordinateWorkflowRun: workflowDaemonProcess({ storage: kit, sessionInput, directory }) as never,
        claimed: {
          protocol: 'v3', automation: null, accountCurrentness: currentness,
          run: { id: runId, automationId: null, attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision, origin: { kind: 'direct' }, workflowAcceptedSnapshotEnvelope: kit.acceptedEnvelope()!, triggerId: null },
        } as never,
      });
      await started;
      // The worker consumes the server's pushed Stop and aborts the active
      // claim; lease renewal no longer polls persisted Workflow control.
      kit.requestControl('cancel_requested');
      workerLifetime.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      await expect(running).resolves.toEqual({ custodySettled: false });

      expect(sessionInput.cancel).toHaveBeenCalledOnce();
      expect(sessionInput.cancel).toHaveBeenCalledWith(expect.objectContaining({ sessionId, localId: 'active' }));
      expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['active']);
      expect(rowFor(kit, 'active')?.lifecycle).toBe('cancel_requested');
      expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
      // The parent ends authored work while terminal recovery retains the exact
      // unresolved child stop. Ending the Run must not claim physical custody settled.
      const settlements = kit.calls.filter((operation) => operation.operation === 'transition' && operation.state !== 'running');
      expect(settlements).toEqual([expect.objectContaining({ state: 'cancelled',
        invocationTransitions: [expect.objectContaining({ lifecycle: 'cancelled' })],
      })]);
      expect(settlements[0]).not.toHaveProperty('custodyState');
      expect(kit.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'pending' });
    } finally {
      workerLifetime.abort();
    }
  });

  it.each(['inline', 'saved', 'saved with newer Home answers'] as const)(
    'carries a direct RPC-admitted %s Workflow through execution and reopens the same durable result',
    async source => {
      const runId = '11111111-1111-4111-8111-111111111111';
      const directory = await projectDirectory();
      const definition: WorkflowDefinitionV1 = {
        version: 1,
        inputs: [],
        defaults: retainedConversationDefaults(),
        blocks: [step('work', { pauseForReview: true })],
        finalOutput: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] },
      };
      const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
      const definitionId = 'saved-workflow';
      const revision = { headerVersion: 1, bodyVersion: 1 };
      function addAnswerFields(value: unknown): unknown {
        if (Array.isArray(value)) return value.map(addAnswerFields);
        if (!value || typeof value !== 'object') return value;
        return Object.fromEntries([...Object.entries(value).map(([field, nested]) =>
          [field, ['keyCensus', 'ownerAccountCurrentness', 'pressedTeamPolicy'].includes(field) ? nested : addAnswerFields(nested)]),
        ['zzNewField', true]]);
      }
      const storage = source === 'saved with newer Home answers'
        ? { ...kit, execute: async (...args: Parameters<typeof kit.execute>) => addAnswerFields(await kit.execute(...args)) }
        : kit;
      const runOwner = createWorkflowRunActionOwner({
        resolveAccountId: async () => accountId,
        storage,
        definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Saved check' } }) },
        resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
        // The exact Machine's inventory is an external boundary, not a
        // replacement for the admission owner's real materialization path.
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
        prepareWorkspace: async () => ({
          ok: true,
          workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
        }),
      });
      const workflowActions = createWorkflowActionExecutor({
        isWorkflowFeatureEnabled: async () => true,
        definitions: unexpectedWorkflowDefinitions(),
        runs: runOwner,
      });
      const actionExecutor = {
        execute: async (
          actionId: Parameters<typeof workflowActions>[0]['actionId'],
          input: unknown,
          context?: Parameters<typeof workflowActions>[0]['context'],
        ) => ({
          ok: true as const,
          // `createCliActionDeps.ts` is the canonical owner that resolves the
          // current Session's machine/directory into the Action context for
          // `workflow.run.start`; this composed executor reproduces only that
          // injection rather than a second target resolver.
          result: await workflowActions({
            actionId,
            input,
            context: { ...context, externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } },
          } as never),
        }),
      };

      await expect(dispatchActionFromRpc({
        actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
        input: { runId, source: source === 'inline' ? { kind: 'inline', definition } : { kind: 'saved', definitionId, revision } },
        localActionContext: {
          surface: 'rpc', authority: 'account_automation', callerPermissionMode: 'safe-yolo',
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'safe-yolo' },
        },
        executor: actionExecutor as never,
      })).resolves.toMatchObject({ ok: true, result: { admission: 'created', run: { id: runId } } });
      const acceptedEnvelope = kit.acceptedEnvelope();
      expect(acceptedEnvelope).not.toBeNull();
      expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope!),
      })).toMatchObject({ kind: 'available', content: { origin: { kind: 'direct' }, source: { kind: source === 'inline' ? 'inline' : 'saved' } } });

      const sessionInput = sessionInputBoundary();
      const coordinate = workflowDaemonProcess({ storage, sessionInput, directory });
      const claimed = {
        protocol: 'v3',
        automation: null,
        accountCurrentness: currentness,
        run: {
          id: runId, automationId: null, attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision, origin: { kind: 'direct' },
          workflowAcceptedSnapshotEnvelope: acceptedEnvelope!, triggerId: null,
        },
      } as never;
      const claimClient = { startRun: vi.fn(), heartbeatRun: vi.fn(async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs), succeedRun: vi.fn(), failRun: vi.fn() };
      const executeClaim = async () => await executeClaimedRun({
        machineId, claimClient,
        heartbeatMs: 60_000, leaseDurationMs: 120_000, coordinateWorkflowRun: coordinate as never, claimed,
      });
      await executeClaim();
      const held = rowFor(kit, 'work')!;
      expect(WorkflowRunSummaryV1Schema.parse(kit.run())).toMatchObject({
        state: 'waiting_for_review', heldCount: 1, attentionRequired: true,
      });
      expect(WorkflowRunSummaryV1Schema.safeParse({ ...kit.run(), unknown: true }).success).toBe(false);
      await workflowActions({ actionId: 'workflow.run.invocations.complete_review',
        input: { runId, invocation: { recordId: held.id }, expectedContentRevision: held.contentRevision,
          mode: 'use_result', value: 'work' },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } });
      expect(WorkflowRunSummaryV1Schema.parse(kit.run())).toMatchObject({ heldCount: 0, attentionRequired: false });
      // A lost claim response reclaims the same Run. The durable completed row
      // is observed, not replayed, so no second Session input is admitted.
      await executeClaim();

      const work = rowFor(kit, 'work');
      expect(work?.lifecycle).toBe('completed');
      expect(openRowProgress(kit, work!).result).toBe('work');
      expect(sessionInput.enqueue).toHaveBeenCalledOnce();
      expect(sessionInput.observe).toHaveBeenCalledOnce();
      expect(claimClient.startRun).not.toHaveBeenCalled();
      expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
      await expect(dispatchActionFromRpc({
        actionId: WORKFLOW_RUN_GET_ACTION_ID_V1, input: { runId, includeUsage: false },
        localActionContext: { surface: 'rpc', authority: 'account_automation' },
        executor: actionExecutor as never,
      })).resolves.toMatchObject({ ok: true, result: { run: { id: runId, state: 'succeeded' }, result: 'work' } });
    },
  );
});

it.each(['shared', 'private', 'default', 'private with Workflow approval', 'withdrawn'] as const)('starts a Workflow Run with the requester’s %s Preset', async access => {
  const asksBeforeStart = access === 'private with Workflow approval';
  const runId = randomUUID();
  const directory = await projectDirectory();
  const requesterAccountId = 'preset-member';
  const { encryption, prepare, accountSecret } = await createDirectRunKeyFixture('e2ee', 1, requesterAccountId);
  const { runCrypto, keyCensus } = await prepare(runId, 3);
  const targetKey = 'agent:happier.agent.codex/codex';
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'release-preset',
    name: 'Release Preset', createdAt: 1, updatedAt: 1, preferredAgentTargetKey: targetKey,
    ...(access === 'default' ? {} : {
      preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: targetKey, modelId: 'preset-model' } },
      defaultPermissionModeByTargetKey: { [targetKey]: 'read-only' },
    }) });
  const input = {
    cwd: directory, intent: 'agent', instructions: 'Check the release', presetId: preset.id,
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
  };
  const workflowInput = { ...input, ...(access === 'shared' ? { waitForCompletion: true } : {}) };
  const workflowProfile = ApprovalProfileV1Schema.parse({
    id: 'ask-before-run', name: 'Ask before starting a Run',
    actions: { [EXECUTION_RUN_START_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } },
  });
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
    defaults: asksBeforeStart ? { approvalProfileId: workflowProfile.id } : {}, blocks: [{ kind: 'action',
    id: 'start-agent', actionId: EXECUTION_RUN_START_ACTION_ID_V1, input: Object.fromEntries(Object.entries(workflowInput)
      .map(([key, value]) => [key, { kind: 'literal', value }])) }] };
  const starts: unknown[] = [];
  let approval: ReturnType<typeof ApprovalRequestV2Schema.parse> | undefined;
  const presetRefusal = { executionRunStart: { runCreation: 'noRunCreated',
    refusal: { code: 'profile_unavailable', phase: 'agent_start_context' } } };
  const presetCause = { errorCode: 'target_unavailable', diagnostic: { reason: 'profile_unavailable' } };
  let withdrawn = false;
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    readApprovalProfile: id => bindApprovalProfileV1([{ id: workflowProfile.id, profile: workflowProfile }], id),
    approvalsCreate: async ({ request }) => {
      approval = ApprovalRequestV2Schema.parse(request);
      return { artifactId: 'preset-start-approval' };
    },
    approvalsGet: async () => approval ?? null,
    // The Preset owner's response and the native launch are host boundaries.
    profileActionExecute: async (request, context) => {
      expect(context.runtimeAccountId).toBe(requesterAccountId);
      if (context.actionCaller?.kind === 'workflowRun') {
        expect(context.actionCaller.authenticatedStarterV1?.requester.accountId).toBe(requesterAccountId);
      }
      expect(request).toMatchObject({ actionId: 'launch_profiles.read', input: { id: preset.id } });
      return { ok: true, result: withdrawn ? { status: 'unavailable', reason: 'not_found' } : {
        status: 'present', profile: preset,
        location: { kind: 'artifact', artifactId: preset.id, headerVersion: 1, bodyVersion: 1, access: access === 'shared' || access === 'withdrawn' ? 'view' : 'owner' },
      } };
    },
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
    executionRunStart: async (_sessionId, request) => {
      starts.push(request);
      return { runId: 'preset-child', callId: 'preset-call', sidechainId: 'preset-call' };
    },
    executionRunWait: async (_sessionId, request) => {
      expect(request.runId).toBe('preset-child');
      // Withdraw access after the host has admitted the child.
      withdrawn = true;
      return { ok: true, status: 'succeeded', result: { run: {
        runId: 'preset-child', callId: 'preset-call', sidechainId: 'preset-call',
        intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
      } } };
    },
  });
  const directly = () => executor.execute(EXECUTION_RUN_START_ACTION_ID_V1, input, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    runtimeAccountId: requesterAccountId, serverId: 'server-1', serverIdentityId: 'server-1', executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
  });
  const direct = await directly();
  expect(direct, JSON.stringify(direct)).toMatchObject({ ok: true });
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, runCrypto, accountId: requesterAccountId,
    authenticatedStarterV1: { requestRef: 'preset-workflow-request', requester: { serverId: 'server-1', accountId: requesterAccountId } } });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId: requesterAccountId,
    origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
  const selectedPreset = { launchProfileId: preset.id, permissionMode: 'read_only',
    backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    ...(access === 'default' ? { childSelection: 'agentDefault' }
      : { modelSelection: { agentTargetKey: targetKey, modelId: 'preset-model' } }) };
  expect(starts).toMatchObject([selectedPreset]);
  starts.length = 0;
  withdrawn = access === 'withdrawn';
  if (withdrawn) {
    expect(await directly()).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: presetRefusal, failureCause: presetCause });
  }
  const coordinate = workflowDaemonProcess({ directory, storage, encryption, accountId: requesterAccountId,
    credentials: { token: 'preset-member-token', encryption: { type: 'legacy', secret: accountSecret } },
    action: { executor, buildContext: async execution => ({
      ...buildWorkflowActionContext(execution), serverId: 'server-1', serverIdentityId: 'server-1', runtimeAccountId: requesterAccountId,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      agentStartContext: { caller: { kind: 'originless', runId: execution.runId, runDepth: execution.workDepth },
        baseline: { machineId, directory }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4,
        callerPermissionCeiling: execution.authorization.admittedPermissionCeiling },
    }), observeRun: async () => { throw new Error('An immediate Run start does not observe the child'); } },
  });
  const result = await coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: encryption.witness, acceptedEnvelope });
  const invocation = rowFor(storage, 'start-agent', runCrypto);
  const progress = invocation && openRowProgress(storage, invocation, runCrypto);
  if (asksBeforeStart) {
    expect(result).toMatchObject({ state: 'paused', reason: 'approval_required' });
    expect(invocation).toMatchObject({ lifecycle: 'waiting_for_approval' });
    expect(approval).toMatchObject({
      status: 'open', actionId: EXECUTION_RUN_START_ACTION_ID_V1,
      executionOriginV1: { approvalProfileId: workflowProfile.id, caller: { kind: 'workflowRun', runId } },
    });
    expect(starts).toEqual([]);
  } else if (access === 'withdrawn') {
    expect(result).toMatchObject({ state: 'failed', reason: 'target_unavailable' });
    expect(progress, JSON.stringify(result)).toMatchObject({
      reason: { code: 'target_unavailable', failureCause: presetCause },
    });
    expect(starts).toEqual([]);
  } else {
    expect(result, JSON.stringify(progress)).toMatchObject({ state: 'succeeded' });
    expect(starts).toMatchObject([selectedPreset]);
    if (access === 'shared') {
      expect(withdrawn).toBe(true);
      expect(await directly()).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: presetRefusal, failureCause: presetCause });
    }
  }
});

it.each(['with its own Agent', 'without an Agent'] as const)('starts an App-saved Workflow with a private Preset %s', async selection => {
  const directory = await projectDirectory();
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const workflowAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const workflowAgentKey = buildBackendTargetKeyV2(workflowAgent);
  const presetAgent = selection === 'with its own Agent' ? buildConfiguredAcpAgentSelectionV1('private-review-agent').agentTarget : undefined;
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'release-preset',
    name: 'Release Preset', createdAt: 1, updatedAt: 1,
    ...(presetAgent ? { preferredAgentTargetKey: buildBackendTargetKeyV2(presetAgent) } : {}) });
  const connectedServices = ConnectedServiceBindingsV2IngressSchema.parse({ v: 2, bindingsByServiceId: {
    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'workflow-account' },
  } });
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {
    agentTarget: workflowAgent, modelSelection: { v: 2, updatedAt: 1,
      ref: { source: 'native', agentTargetKey: workflowAgentKey, modelId: 'workflow-model' } },
    connectedServices, acpSessionModeId: 'plan',
    sessionConfigOptionOverrides: { v: 1, updatedAt: 1, overrides: { indexing: { value: false, updatedAt: 1 } } },
  }, blocks: [{ kind: 'action', id: 'start-agent', actionId: EXECUTION_RUN_START_ACTION_ID_V1, input: {
    intent: { kind: 'literal', value: 'agent' },
    instructions: { kind: 'literal', value: 'Check the release' },
    presetId: { kind: 'literal', value: preset.id },
    retentionPolicy: { kind: 'literal', value: 'ephemeral' },
    runClass: { kind: 'literal', value: 'bounded' },
    ioMode: { kind: 'literal', value: 'request_response' },
  } }] });
  const starts: unknown[] = [];
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    profileActionExecute: async (request, context) => {
      expect(context.runtimeAccountId).toBe(accountId);
      expect(request).toMatchObject({ actionId: 'launch_profiles.read', input: { id: preset.id } });
      return { ok: true, result: { status: 'present', profile: preset,
        location: { kind: 'artifact', artifactId: preset.id, headerVersion: 1, bodyVersion: 1, access: 'owner' } } };
    },
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
    executionRunStart: async (_sessionId, request) => {
      starts.push(request);
      return { runId: 'preset-child', callId: 'preset-call', sidechainId: 'preset-call' };
    },
  });
  const { encryption, admissionCensus } = await createDirectRunKeyFixture('plain');
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const externalActionTarget = { kind: 'machine', machineId, project: { machineId, directory } } as const;
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Release check' } }) },
    resolveEncryption: async () => encryption,
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({ ok: true,
      workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }) }),
  });
  const start = async (label: string, request: Pick<WorkflowRunStartRequestV1, 'source' | 'inputs' | 'metadata'>) => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, keyCensus: admissionCensus(runId) });
    stores.set(runId, storage);
    await expect(owner.execute({
      actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      input: WorkflowRunStartRequestV1Schema.parse({ runId, ...request }),
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
        runtimeAccountId: accountId, serverId: 'server-1', serverIdentityId: 'server-1', externalActionTarget },
    })).resolves.toMatchObject({ admission: 'created', run: { id: runId } });
    starts.length = 0;
    const coordinate = workflowDaemonProcess({ directory, storage, encryption, accountId,
      credentials: { token: 'preset-owner-token', encryption: null },
      action: { executor, buildContext: async execution => ({
        ...buildWorkflowActionContext(execution), serverId: 'server-1', serverIdentityId: 'server-1', runtimeAccountId: accountId,
        externalActionTarget, sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        agentStartContext: { caller: { kind: 'originless', runId: execution.runId, runDepth: execution.workDepth },
          baseline: { machineId, directory }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4,
          callerPermissionCeiling: execution.authorization.admittedPermissionCeiling },
      }), observeRun: async () => { throw new Error('An immediate Run start does not observe the child'); } },
    });
    const result = await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
      accountCurrentness: encryption.witness, acceptedEnvelope: storage.acceptedEnvelope()! });
    const invocation = rowFor(storage, 'start-agent');
    const progress = invocation && openRowProgress(storage, invocation);
    expect(result, `${label}: ${JSON.stringify(progress)}`).toMatchObject({ state: 'succeeded' });
    expect.soft(starts, label).toMatchObject([presetAgent
      ? { launchProfileId: preset.id, backendTarget: presetAgent, childSelection: 'agentDefault' }
      : { launchProfileId: preset.id, backendTarget: workflowAgent, agentModeId: 'plan',
        sessionConfigOptionOverrides: { overrides: { indexing: { value: false } } },
        modelSelection: { agentTargetKey: workflowAgentKey, modelId: 'workflow-model' }, connectedServices }]);
    if (presetAgent) {
      expect.soft(starts[0], label).not.toHaveProperty('modelSelection');
      expect.soft(starts[0], label).not.toHaveProperty('connectedServices');
      expect.soft(starts[0], label).not.toHaveProperty('agentModeId');
      expect.soft(starts[0], label).not.toHaveProperty('sessionConfigOptionOverrides');
    }
    return { runId, storage, invocation, progress };
  };

  const original = await start('First admission', { source: { kind: 'saved', definitionId, revision } });
  if (!presetAgent) return;
  const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: original.runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(original.storage.acceptedEnvelope()!) });
  if (accepted.kind !== 'available' || !original.invocation || !original.progress) {
    throw new Error('The saved Workflow Run did not retain its snapshot and Start run attempt');
  }
  const prepared = prepareWorkflowRunStartV1({ definition: accepted.content.authoredDefinition,
    acceptedContext: accepted.content, replay: { runId: original.runId } });
  await start('Run again', { source: prepared.source, inputs: prepared.inputs, metadata: prepared.metadata });
  await start('Test Step', { source: { kind: 'inline', sourceArtifactId: definitionId, definition,
    testStep: { fromOccurrencePath: original.progress.invocationPath,
      seed: { seededFromRunId: original.runId, sourceAttemptId: original.invocation.id } } } });
});

it.each([
  { label: 'Session keeps the default Role', actionId: null, source: 'default' },
  { label: 'Review uses its own reviewer and the default Preset saved secret', actionId: REVIEW_START_ACTION_ID_V1, source: 'secret' },
  { label: 'Review refuses the default Preset missing secret', actionId: REVIEW_START_ACTION_ID_V1, source: 'missing-secret' },
  { label: 'Delegate uses its own permission and the default Preset saved secret', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'secret' },
  { label: 'Delegate refuses the default Preset missing secret', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'missing-secret' },
  { label: 'Review with a plain default Preset', actionId: REVIEW_START_ACTION_ID_V1, source: 'plain' },
  { label: 'Delegate with a plain default Preset', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'plain' },
  { label: 'Review refuses its own Session Preset even when it matches the default', actionId: REVIEW_START_ACTION_ID_V1, source: 'review-preset' },
  { label: 'Delegate refuses its own Session Preset', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'step-preset' },
  { label: 'Delegate refuses a Session Role bound from a Workflow engine input', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'bound-role' },
  { label: 'Delegate refuses its own Session Role', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'step-role' },
] as const)('starts an App-saved Workflow with a default Session Preset: $label', async ({ actionId, source }) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const serverId = 'server-1';
  const address = { serverId, sessionId };
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const roleId = 'release-role';
  const modelId = 'release-model';
  const roleInstructions = 'Keep the release checklist current.';
  const role = RoleArtifactV1Schema.parse({
    name: 'Release Role', instructions: roleInstructionsFromTextV1(roleInstructions),
    runsAs: { kind: 'session' }, engine: { agentTargetKey }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true,
  });
  const secretName = 'RELEASE_TOKEN';
  const secretId = 'release-saved-secret';
  const secretValue = 'fixture-release-value';
  const preset = { ...LaunchProfileV2Schema.parse({
    v: SESSION_PRESET_BODY_VERSION, id: 'release-preset', name: 'Release Preset', createdAt: 1, updatedAt: 1,
    preferredAgentTargetKey: agentTargetKey,
    preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey, modelId } },
    ...(source === 'secret' || source === 'missing-secret' ? { envVarRequirements: [{ name: secretName, required: true }] } : {}),
    ...(source !== 'plain' && source !== 'bound-role' ? { startsAs: { kind: 'role', roleId } } : {}),
  }), ...(source === 'secret' ? { secretBindings: { [secretName]: secretId } } : {}) };
  const input = actionId === REVIEW_START_ACTION_ID_V1
    ? { target: { kind: 'detached' }, cwd: directory, scope: 'repository', instructions: 'Review the release.',
      reviewers: [{ kind: 'engine', engineId: 'codex', ...(source === 'review-preset' ? { launchProfileId: preset.id } : {}) }],
      permissionMode: 'read_only', then: 'report' }
    : { sessionId, permissionMode: 'read_only', instructions: 'Check the release.', backendTargetKeys: [agentTargetKey],
      ...(source === 'step-preset' ? { launchProfileId: preset.id } : {}),
      ...(source === 'step-role' ? { roleId } : {}) };
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1,
    inputs: source === 'bound-role' ? [{ name: 'engine', valueType: 'json', required: true }] : [],
    defaults: {
      ...(source === 'step-preset' || source === 'step-role' ? {} : { profileId: preset.id }),
    },
    blocks: [actionId === null ? step('launch') : { kind: 'action', id: 'launch', actionId,
      input: {
        ...Object.fromEntries(Object.entries(input).map(([field, value]) => [field, { kind: 'literal', value }])),
        ...(source === 'bound-role' ? { roleId: { kind: 'input', name: 'engine', path: ['role'] } } : {}),
      } }],
  });

  // Exercise the real Account Workflow owner and Action executor. Storage, catalog and launch are transport boundaries.
  const { encryption, admissionCensus } = await createDirectRunKeyFixture('plain');
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, keyCensus: admissionCensus(runId) });
  const externalActionTarget = { kind: 'machine', machineId, project: { machineId, directory } } as const;
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage,
    definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Release check' } }) },
    resolveEncryption: async () => encryption,
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      resolveSessionTarget: async target => target === sessionId
        || (target && typeof target === 'object' && !Array.isArray(target)
          && target.sessionId === sessionId && target.serverId === serverId)
        ? { address, machineId } : null,
      admitSessionAuthority: async target => target.address.sessionId === sessionId,
      readLaunchProfile: async id => id === preset.id ? preset : null,
      readRoleSelection: async id => id === roleId ? { settingsRoles: { [roleId]: role } } : {},
      readActionContract: async action => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(action)))),
    } }),
    admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({ ok: true,
      workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }) }),
  });
  const admit = () => owner.execute({
    actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
    input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'saved', definitionId, revision },
      ...(source === 'bound-role' ? { inputs: { engine: { role: roleId } } } : {}) }),
    context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      runtimeAccountId: accountId, serverId, serverIdentityId: serverId, externalActionTarget },
  });
  if (source === 'step-role' || source === 'step-preset' || source === 'bound-role') {
    await expect(admit()).rejects.toMatchObject({ code: 'role_runs_as_mismatch', effectAttempted: false,
      details: { blockId: 'launch', roleId } });
    return;
  }
  await expect(admit()).resolves.toMatchObject({ admission: 'created', run: { id: runId } });

  const acceptedEnvelope = storage.acceptedEnvelope()!;
  if (actionId === null) {
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
    })).toMatchObject({ kind: 'available', content: { materializedLeaves: [
      { blockId: 'launch', selection: { profileId: preset.id }, role: { roleId, runsAs: { kind: 'session' } } },
    ] } });
    return;
  }

  const reviewRecords = createInMemoryReviewRecordPortV1();
  const { assertRequiredMachineSecrets, resolveSecretReferenceOverlayEnvironment } = await import('@/settings/secrets/secretReferenceOverlay');
  const backgroundStarts: Array<{ sessionId: string | null; request: unknown; secretEnvironment: Readonly<Record<string, string>> }> = [];
  let launchRefusal: unknown;
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    profileActionExecute: async request => {
      expect(request).toMatchObject({ actionId: 'launch_profiles.read', input: { id: preset.id } });
      return { ok: true, result: { status: 'present', profile: preset,
        location: { kind: 'artifact', artifactId: preset.id, headerVersion: 1, bodyVersion: 1, access: 'owner' } } };
    },
    roleActionExecute: async ({ input }) => {
      expect(input).toMatchObject({ roleId });
      return { roleId, role, shared: false, viewOnly: false, migratedFromV0_2: false };
    },
    reviewRecords: () => reviewRecords,
    reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
    executionRunStart: async (targetSessionId, request) => {
      // Run the launch's production secret resolution against a fixture Machine and Saved Secret store.
      try {
        assertRequiredMachineSecrets(request.requiredMachineSecretNames ?? [], {});
        const secretEnvironment = request.secretReferenceOverlay ? resolveSecretReferenceOverlayEnvironment({
          secretReferenceOverlay: request.secretReferenceOverlay,
          accountSettings: {},
          settingsSecretsReadKeys: [],
          savedSecretMaterializer: {
            readSharedResourceRevisionRefusal: () => null,
            resolve: ref => ref === secretId ? { status: 'ready', value: secretValue } : { status: 'missing' },
          },
        }) : {};
        backgroundStarts.push({ sessionId: targetSessionId, request, secretEnvironment });
      } catch (error) {
        launchRefusal = error;
        throw error;
      }
      return { runId: 'preset-child', callId: 'preset-call', sidechainId: 'preset-call' };
    },
  });
  const buildActionContext = createWorkflowActionContextResolver(async () => ({
    agentStartPolicySnapshot: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 4,
      allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
  }) as Awaited<ReturnType<Parameters<typeof createWorkflowActionContextResolver>[0]>>);
  const coordinate = workflowDaemonProcess({ directory, storage, encryption, accountId,
    credentials: { token: 'preset-owner-token', encryption: null },
    action: { executor, buildContext: async execution => ({
      ...await buildActionContext(execution), serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
    }), observeRun: async () => ({ kind: 'observation_pending', code: 'execution_run_observation_unavailable' }) },
  });
  const result = await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
    accountCurrentness: encryption.witness, acceptedEnvelope });
  const invocation = rowFor(storage, 'launch');
  const progress = invocation && openRowProgress(storage, invocation);
  const outcome = JSON.stringify({ result, progress });
  if (source === 'missing-secret') {
    expect(launchRefusal, outcome).toMatchObject({ code: 'provider_secret_missing', requirementName: secretName });
    expect(backgroundStarts).toEqual([]);
    return;
  }
  if (source === 'review-preset') {
    expect(result, outcome).toMatchObject({ state: 'failed', reason: 'role_runs_as_mismatch' });
    expect(backgroundStarts).toEqual([]);
    return;
  }
  expect(backgroundStarts, outcome).toMatchObject([{
    sessionId: actionId === REVIEW_START_ACTION_ID_V1 ? null : sessionId,
    request: { intent: actionId === REVIEW_START_ACTION_ID_V1 ? 'review' : 'delegate', backendTarget: agentTarget,
      permissionMode: 'read_only', launchProfileId: preset.id, modelSelection: { agentTargetKey, modelId } },
  }]);
  expect(backgroundStarts[0]?.request).not.toHaveProperty('roleId');
  if (source === 'secret') expect(backgroundStarts[0]?.secretEnvironment).toEqual({ [secretName]: secretValue });
});

it.each(['direct', 'child', 'bound engines', 'existing Session'] as const)(
  'checks where the Role will run at Workflow Start (%s)', async shape => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const definitionId = randomUUID();
    const childId = randomUUID();
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const serverId = 'server-1';
    const address = { serverId, sessionId };
    const writesIntoSession = shape === 'existing Session';
    const execution = { roleId: writesIntoSession ? 'scout' : 'assistant',
      executionTarget: { kind: writesIntoSession ? 'session' as const : 'detached_run' as const },
      conversation: writesIntoSession ? retainedConversationDefaults().conversation : { kind: 'fresh' as const } };
    const check = step('check', { execution });
    const child: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [check] };
    const definition: WorkflowDefinitionV1 = shape === 'child' ? { ...child, blocks: [
      { kind: 'workflow', id: 'member', workflowRef: childId, input: {} },
    ] } : shape === 'bound engines' ? {
      ...child, inputs: [{ name: 'engines', valueType: 'json', required: true }], blocks: [{
        kind: 'loop', id: 'panel', repetition: { kind: 'items', items: { kind: 'input', name: 'engines' },
          execution: 'parallel', failurePolicy: 'collect_outcomes' },
        body: [step('check', { execution: { executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' },
          engine: { kind: 'item', field: 'value' } } })],
      }],
    } : child;
    const { encryption, admissionCensus } = await createDirectRunKeyFixture('plain');
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, keyCensus: admissionCensus(runId) });
    const externalActionTarget = { kind: 'machine', machineId, project: { machineId, directory } } as const;
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage,
      definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Role launch check' } }) },
      resolveEncryption: async () => encryption,
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readScheduledRoleManagedDefaults: async () => ({}),
        readRoleSelection: async () => ({ defaultEngine: { agentTargetKey } }),
        readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childId
          ? { definition: child, sourceKey: childId, definitionId: childId, revision } : null,
        resolveSessionTarget: async target => target === sessionId ? { address, machineId } : null,
        admitSessionAuthority: async target => target.address.sessionId === sessionId,
      } }),
      admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }) }),
    });
    const admit = () => owner.execute({
      actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'saved', definitionId, revision },
        ...(shape === 'bound engines' ? { inputs: { engines: [{ role: 'scout' }, { role: 'assistant' }] } } : {}) }),
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
        runtimeAccountId: accountId, serverId, serverIdentityId: serverId, externalActionTarget },
    });
    if (writesIntoSession) {
      await expect(admit()).resolves.toMatchObject({ admission: 'created' });
      const sessionInput = sessionInputBoundary();
      await expect(workflowDaemonProcess({ directory, storage, encryption, sessionInput })({
        runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness,
        acceptedEnvelope: storage.acceptedEnvelope()!,
      })).resolves.toMatchObject({ state: 'succeeded' });
      expect(sessionInput.enqueue).toHaveBeenCalledOnce();
      expect(sessionInput.enqueue.mock.calls[0]?.[0].text).toContain('role_id="scout"');
      expect(sessionInput.enqueue.mock.calls[0]?.[0].text).toContain('check');
      return;
    }
    await expect(admit()).rejects.toMatchObject({ code: 'role_runs_as_mismatch', effectAttempted: false,
      details: { blockId: 'check', roleId: 'assistant' } });
    expect(storage.acceptedEnvelope()).toBeNull();
  },
);

it.each([
  ['retained failures', undefined, ['setup-step', 'first', 'cleanup']],
  // The App sends the reviewed steps themselves, bound to the saved suite they come from.
  ['retained failures of an App start', undefined, ['setup-step', 'first', 'cleanup']],
  // CI names only the computer and the folder. The first Run saved the Workspace found for them.
  ['retained failures of a repository suite', undefined, ['setup-step', 'first', 'cleanup']],
  ['explicit', { kind: 'exact', tests: [{ blockId: 'second' }] }, ['setup-step', 'second', 'cleanup']],
  ['loop row', { kind: 'exact', tests: [{ blockId: 'second', scope: [{ kind: 'iteration', blockId: 'matrix', index: 1 }] }] },
    ['setup-step', 'second', 'cleanup']],
  ['W1 wrapped loop row', { kind: 'exact', tests: [{ blockId: 'second', scope: [{ kind: 'iteration', blockId: 'matrix', index: 1 }] }] },
    ['setup-step', 'before-second', 'second', 'after-second', 'cleanup']],
  ['changed', { kind: 'changed_files', complete: true, paths: ['src/second/file.ts'] }, ['setup-step', 'second', 'cleanup']],
  ['unpatterned', { kind: 'changed_files', complete: true, paths: ['other/file.ts'] }, ['setup-step', 'third', 'cleanup']],
  ['none', { kind: 'changed_files', complete: true, paths: ['other/file.ts'] }, []],
  ['incomplete', { kind: 'changed_files', complete: false, paths: ['other/file.ts'] }, ['setup-step', 'first', 'second', 'third', 'cleanup']],
  ['unavailable', { kind: 'changed_files', complete: true }, ['setup-step', 'first', 'second', 'third', 'cleanup']],
] as const)('starts a saved suite with %s test selection', async (scenario, testSelection, expected) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const tests = new Map<string, { revision: typeof revision; definition: WorkflowDefinitionV1 }>();
  const blocks = ['first', 'second', 'third'].map(id => {
    const artifactId = randomUUID();
    tests.set(artifactId, { revision, definition: { version: 1, purpose: 'test',
      ...(scenario === 'unpatterned' && id === 'third' ? {} : { pathPatterns: [`src/${id}/**`] }),
      inputs: [], defaults: retainedConversationDefaults(), blocks: [step(id)] } });
    return { kind: 'workflow' as const, id, workflowRef: artifactId, input: {}, onFailure: { then: 'continue' as const } };
  });
  const wrapped = scenario === 'W1 wrapped loop row';
  const loopRow = wrapped || scenario === 'loop row';
  const members: WorkflowDefinitionV1['blocks'] = wrapped ? blocks.map((test) => ({
    kind: 'group', id: `wrap-${test.id}`,
    body: [...(test.id === 'third' ? [] : [{
      kind: 'group' as const, id: `setup-${test.id}`, purpose: 'setup' as const, body: [step(`before-${test.id}`)],
    }]), test],
    always: [step(`after-${test.id}`)],
  })) : blocks;
  const testBlocks: WorkflowDefinitionV1['blocks'] = loopRow ? [members[0]!, {
    kind: 'loop', id: 'matrix', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [members[1]!],
  }, members[2]!] : members;
  const definition: WorkflowDefinitionV1 = { version: 1, purpose: 'suite', inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'group', id: 'setup', purpose: 'setup', body: [step('setup-step')] }, ...testBlocks], alwaysAtEnd: [step('cleanup')] };
  const saved = structuredClone(definition);
  let currentDefinition = definition;
  const retainedFailures = testSelection === undefined;
  const workflow = 'repo:.happier/workflows/suite.yaml';
  const fromRepository = scenario === 'retained failures of a repository suite';
  const source = () => fromRepository ? { kind: 'repo', workflow } : scenario === 'retained failures of an App start'
    ? { kind: 'inline', sourceArtifactId: definitionId, definition: currentDefinition } : { kind: 'saved', definitionId, revision };
  const nextRunId = randomUUID();
  const next = createWorkflowRunStorageTestkit({ runId: nextRunId, machineId, origin: { kind: 'direct' } });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const prepareWorkspace = vi.fn(async () => ({ ok: true as const,
    workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory,
      ...(fromRepository ? { workspaceRefId: 'suite-checkout' } : {}) } } }));
  const admitProjectWorkspace = vi.fn(async () => ({ ok: true as const, prepareWorkspace,
    ...(fromRepository ? { openRepository: async () => ({ get: async () => ({ workflow, path: '.happier/workflows/suite.yaml',
      digest: 'a'.repeat(64), consent: 'trusted' as const, yaml: 'suite',
      document: { kind: 'happier.workflow' as const, version: 1 as const, definition: currentDefinition } }) }) } : {}) }));
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage: { execute: async (operation, options) =>
      await (operation.runId === nextRunId ? next : storage).execute(operation, options) },
    definitions: { get: async () => ({ definitionId, revision, definition: currentDefinition, metadata: { title: 'Suite selection' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readWorkflowDefinition: async ref => ref.kind === 'artifact'
        ? { sourceKey: ref.artifactId, definitionId: ref.artifactId, ...tests.get(ref.artifactId)! } : null,
    } }),
    admitProjectWorkspace,
  });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  await owner.execute({
    actionId: 'workflow.run.start',
    input: WorkflowRunStartRequestV1Schema.parse({ runId, source: source(), testSelection }),
    context,
  });
  const sessionInput = sessionInputBoundary(retainedFailures ? { first: 'failed', second: 'failed' } : {});
  const result = await workflowDaemonProcess({ directory, storage, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
    acceptedEnvelope: storage.acceptedEnvelope()!,
  });
  if (retainedFailures) {
    expect(result).toMatchObject({ state: 'failed' });
    currentDefinition = { ...definition, blocks: definition.blocks.filter(block => block.id !== 'second') };
    const start = () => owner.execute({
      actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId: nextRunId, source: source(),
        testSelection: { kind: 'failed_in_run', runId } }),
      context,
    });
    const selection = { tests: [{ blockId: 'first', scope: [] }], missingTests: [{ blockId: 'second', scope: [] }] };
    expect(await start()).toMatchObject({ admission: 'created', testSelection: selection });
    expect(await start()).toMatchObject({ admission: 'existing', testSelection: selection });
    const retryInput = sessionInputBoundary();
    expect(await workflowDaemonProcess({ directory, storage: next, sessionInput: retryInput })({
      runId: nextRunId, attempt: 0, expectedRevision: next.run().revision, accountCurrentness: currentness,
      acceptedEnvelope: next.acceptedEnvelope()!,
    })).toMatchObject({ state: 'succeeded' });
    expect(retryInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(expected);
    return;
  }
  expect(result).toMatchObject(scenario === 'none' ? { state: 'skipped', reason: 'no_matching_tests' } : { state: 'succeeded' });
  expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(expected);
  if (scenario === 'none') {
    expect(admitProjectWorkspace).not.toHaveBeenCalled();
    expect(prepareWorkspace).not.toHaveBeenCalled();
  }
  if (scenario === 'explicit' || scenario === 'changed' || loopRow) {
    for (const id of ['first', 'third']) {
      const row = rowFor(storage, id)!;
      expect(row.lifecycle).toBe('skipped');
      expect(openRowProgress(storage, row).reason?.code).toBe('not_selected');
    }
  }
  if (loopRow) {
    const occurrences = storage.rows().flatMap(({ index }) => {
      const progress = openRowProgress(storage, index);
      return progress.invocationPath.blockId === 'second' && progress.invocationPath.scope.length === 1 ? [{
        scope: progress.invocationPath.scope, lifecycle: index.lifecycle, reason: progress.reason?.code,
      }] : [];
    });
    expect(occurrences).toEqual([
      { scope: [{ kind: 'iteration', blockId: 'matrix', index: 0 }], lifecycle: 'skipped', reason: 'not_selected' },
      { scope: [{ kind: 'iteration', blockId: 'matrix', index: 1 }], lifecycle: 'completed', reason: undefined },
    ]);
  }
  if (scenario === 'incomplete' || scenario === 'unavailable') {
    const reopened = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context });
    expect(reopened).toMatchObject({ acceptedContext: { testSelection: { changedFilesIncomplete: true } } });
  }
  expect(definition).toEqual(saved);
});

it.each(['inline', 'saved', 'suite', 'size default', 'size override', 'no suite size', 'one suite size', 'sized suite', 'serial sizes', 'helper', 'open failure', 'late open'] as const)('owns the Browser for an ordinary %s Workflow start', async (kind) => {
  const { captureWorkflowReviewV1 } = await import('@happier-dev/protocol/workflows/workflowReviewCaptureV1');
  const { createBrowserAutomationCdpAdapter } = await import('../browser/automation/adapters/cdp');
  type Query = import('../browser/automation/adapters/cdp').BrowserAutomationCdpPageQueryInput;
  const { createBrowserAutomationDaemonService } = await import('../browser/automation/service');
  const { createBrowserAutomationRoutes } = await import('../browser/automation/routes');
  const { readBrowserSurfaceSessionAccountIdV1 } = await import('@happier-dev/protocol/browser/session/surfaceId');
  const { createBrowserStoragePartitionOwner } = await import('../browser/storage/partitions');
  const { createBrowserProfileStore, deriveSessionBrowserProfileId } = await import('../browser/profiles/store');
  type BrowserCommand = import('@happier-dev/protocol/browser/control/v1').BrowserCommandV1;
  const directory = await projectDirectory();
  const requester = 'workflow-requester';
  const runId = randomUUID();
  const retryRunId = randomUUID();
  const sizedSuite = kind === 'sized suite' || kind === 'serial sizes';
  const singleSizeSuite = kind === 'one suite size';
  const savedDesktopSuite = singleSizeSuite || kind === 'no suite size';
  const desktop = { kind: 'custom', width: 900, height: 700 } as const;
  const phone = { kind: 'custom', width: 390, height: 844 } as const;
  const definitionId = randomUUID();
  const childId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const appUrl = 'https://ledger.test/';
  const scenario = { scenarioId: 'ledger', targetId: 'desktop', attempt: 1 };
  const draft = captureWorkflowReviewV1({
    kind: 'review', reviewId: 'review', reviewerId: 'tester', roundOrdinal: 1, scenarios: [scenario],
  }, {
    v: 1, targets: [{ targetId: 'desktop', kind: 'browser',
      ...(savedDesktopSuite ? { viewport: { width: desktop.width, height: desktop.height } }
        : sizedSuite || kind === 'size default' || kind === 'size override' ? { viewport: { width: phone.width, height: phone.height } } : {}) }], scenarios: [{ scenarioId: 'ledger', title: 'Ledger' }],
    recordings: [], notCovered: [],
    steps: [{ ...scenario, stepId: 'ready', occurrence: 1, title: 'Ledger ready', verdict: 'passed', verification: 'checked', moments: [],
      actions: [{ actionId: 'browser.automation.check', requestId: 'recorded-check', status: 'succeeded', input: {
        v: 1, automationRequestId: 'recorded-check', browserSessionId: 'recorded-session', viewId: 'recorded-view',
        navigationGeneration: 1, requestedBy: 'system', requesterRef: { kind: 'workflow', id: 'review' },
        actionKind: 'check', payload: { locator: 'text=Ready', expect: { kind: 'visible' } },
      } }],
    }],
  }).drafts[0]!.definition!;
  const rules = { v: 1, services: [{ id: 'ledger', name: 'Ledger', mode: 'answers', origins: ['https://ledger.test'], answers: [] }] };
  const setup = draft.blocks[0]!;
  if (setup.kind !== 'group') throw new Error('Expected captured setup');
  const openPage = setup.body[0]!;
  const checkPage = draft.blocks[1]!;
  if (openPage.kind !== 'action' || checkPage.kind !== 'action') throw new Error('Expected captured open and check');
  const secondPage = { ...openPage, id: 'second_page', input: {
    ...openPage.input, viewId: { kind: 'literal', value: 'authored-view' } as const,
  } };
  const helper: WorkflowDefinitionV1 = { version: 1, inputs: draft.inputs, defaults: {}, blocks: [setup] };
  const branch = { kind: 'loop', id: 'data', repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'collect_outcomes',
    items: { kind: 'literal', value: [{ name: 'First cart' }, { name: 'Second cart' }] } }, body: [checkPage] } as const;
  const child: WorkflowDefinitionV1 = { ...draft, blocks: [{
    kind: 'action', id: 'rules', actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, input: { rules: { kind: 'literal', value: rules } },
  }, ...(sizedSuite ? [setup, branch] : draft.blocks)] };
  const sizeMember = { kind: 'workflow', id: 'member', workflowRef: childId,
    input: { app_url: { kind: 'input', name: 'app_url' }, browser_size: { kind: 'item', field: 'value', path: ['emulation'] } },
    onFailure: { then: 'continue' },
  } satisfies WorkflowDefinitionV1['blocks'][number];
  const suiteSizeItems = [{ name: 'Phone', emulation: phone }, ...singleSizeSuite ? [] : [{ name: '900 x 700', emulation: desktop }]];
  const definition: WorkflowDefinitionV1 = sizedSuite || singleSizeSuite ? { ...draft, purpose: 'suite', inputs: [draft.inputs[0]!], blocks: [{
    kind: 'loop', id: 'sizes', repetition: {
      kind: 'items', items: { kind: 'literal', value: suiteSizeItems },
      execution: kind === 'serial sizes' ? 'sequential' : 'parallel', failurePolicy: 'collect_outcomes',
    },
    body: kind === 'serial sizes' ? [{
      kind: 'group', id: 'wrapped', body: [
        { kind: 'group', id: 'per-test', purpose: 'setup', body: [{
          kind: 'action', id: 'shared-reset', actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set,
          input: { rules: { kind: 'literal', value: rules } },
        }] },
        sizeMember,
      ],
    }] : [sizeMember],
  }] } : kind === 'no suite size' ? { ...draft, purpose: 'suite', inputs: [draft.inputs[0]!], blocks: [{
    ...sizeMember, input: { app_url: sizeMember.input.app_url },
  }] } : kind === 'suite' ? { ...draft, purpose: 'suite', blocks: [
    setup,
    { kind: 'loop', id: 'matrix', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [{
      kind: 'workflow', id: 'member', workflowRef: childId, input: { app_url: { kind: 'input', name: 'app_url' } },
    }] },
  ] } : kind === 'helper' ? { ...draft, blocks: [
    { kind: 'workflow', id: 'sign_in', workflowRef: childId, input: { app_url: { kind: 'input', name: 'app_url' } } },
    { ...checkPage, input: { ...checkPage.input, navigationGeneration: { kind: 'literal', value: 1 } } },
  ] } : kind === 'saved' ? { ...child, blocks: [child.blocks[0]!, setup, {
    ...checkPage, input: { ...checkPage.input, navigationGeneration: {
      kind: 'result', producer: { blockId: setup.id, scope: { kind: 'current' } },
      path: [openPage.id, 'events', 'last', 'navigationGeneration'],
    } },
  }, secondPage] }
    : kind === 'late open' ? { ...draft, blocks: [{ ...setup, body: [{ ...openPage, timeoutMs: 200 }] }, checkPage] } : child;
  const storage = createWorkflowRunStorageTestkit({ runId, accountId: requester, machineId, origin: { kind: 'direct' } });
  const retry = createWorkflowRunStorageTestkit({ runId: retryRunId, accountId: requester, machineId, origin: { kind: 'direct' } });
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => requester,
    storage: { execute: async (operation, options) => (operation.runId === retryRunId ? retry : storage).execute(operation, options) },
    definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Ledger' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
      readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childId
        ? { sourceKey: childId, definitionId: childId, revision, definition: kind === 'helper' ? helper : child } : null,
    } }),
    admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({ ok: true,
      workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }) }),
  });
  const source = kind === 'inline' ? { kind: 'inline', definition } as const : { kind: 'saved', definitionId, revision } as const;
  const context = { surface: kind === 'inline' ? 'ui' : 'cli', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  await expect(owner.execute({
    actionId: 'workflow.run.start',
    input: { runId, source, inputs: { app_url: appUrl, ...(kind === 'size override' ? { browser_size: desktop } : {}) } },
    context,
  })).resolves.toMatchObject({ admission: 'created', run: { id: runId } });

  const profileRoot = join(directory, 'browser-storage');
  const profiles = createBrowserProfileStore({ storageRootDirectory: profileRoot,
    partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: profileRoot }) });
  const purge = vi.spyOn(profiles, 'purgeForSessionDeleted');
  const open = new Map<string, Extract<BrowserCommand, { kind: 'openView' }>>();
  const engines = new Set<string>();
  const closedAtPurge: boolean[] = [];
  let lateAnswer = false;
  const commands: BrowserCommand[] = [];
  const checks: Query[] = [];
  let retrying = false;
  const order: string[] = [];
  const broker = createBrowserDaemonControlBroker();
  broker.registerAdapter({
    adapterKind: 'chromiumSidecar', supportsOpenView: () => true, ownsView: ({ viewId }) => open.has(viewId),
    listViews: sessionId => [...open.values()].filter(view => view.browserSessionId === sessionId)
      .map(({ browserSessionId, viewId, target, platform }) => ({
        browserSessionId, viewId, target, platform, sourceId: viewId, adapterKind: 'chromiumSidecar', events: [],
      })),
    async dispatchCommand(command, scope) {
      commands.push(command);
      if (command.kind !== 'openView' && command.kind !== 'closeView') throw new Error('Unexpected Browser command');
      const { browserSessionId, viewId, commandId } = command;
      if (command.kind === 'openView') {
        if (sizedSuite) order.push(command.emulation?.kind === 'custom' ? String(command.emulation.width) : 'no size');
        const profileId = deriveSessionBrowserProfileId(browserSessionId);
        if (!engines.has(browserSessionId)) {
          engines.add(browserSessionId);
          profiles.register({ profileId, storageMode: 'ephemeral', owner: { kind: 'session', id: browserSessionId },
            cleanupOnSessionClose: true, beforePurge: async () => {
              closedAtPurge.push(![...open.values()].some(view => view.browserSessionId === browserSessionId));
              engines.delete(browserSessionId);
            } });
          await mkdir(profiles.resolveProfileDirectory(profileId), { recursive: true });
        }
        if (kind === 'open failure') return { v: 1, commandId, status: 'failed',
          error: { code: 'adapter_unavailable', message: 'Open failed', retryable: false } };
        if (kind === 'late open') {
          const signal = scope?.signal;
          if (!signal) throw new Error('Expected open deadline');
          if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
          // The remote Browser accepted this Open before the Action deadline fired.
          await new Promise<void>(resolve => setImmediate(resolve));
          lateAnswer = true;
        }
        open.set(viewId, command);
        if (kind === 'saved' && viewId === runId) open.set('popup', { ...command, viewId: 'popup' });
      } else {
        if (sizedSuite) {
          const closing = open.get(viewId)?.emulation;
          if (closing?.kind === 'custom') order.push('close ' + closing.width);
        }
        open.delete(viewId);
      }
      return { v: 1, commandId, status: 'dispatched', adapterKind: 'chromiumSidecar',
        events: command.kind === 'openView' ? [{
          kind: 'navigationCommitted', eventId: commandId, occurredAt: 1, browserSessionId, viewId,
          navigationGeneration: 1, currentUrl: appUrl,
        }] : [] };
    },
  });
  const hasOpenView = (id: string) => commands.some(command =>
    command.browserSessionId === id && 'viewId' in command && open.has(command.viewId));
  const openWhenRulesStopped: string[] = [];
  const rulesOwner = createBrowserRequestRulesOwner({ isOpen: hasOpenView, stop: async id => {
    if (hasOpenView(id)) openWhenRulesStopped.push(id);
  } });
  const rulesSet = vi.spyOn(rulesOwner, 'set');
  const control = createBrowserDaemonControlRoutes({ broker, profiles, requestRules: rulesOwner });
  const featureGate = createBrowserDaemonFeatureGate({
    env: { NODE_ENV: 'test' },
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
      features: { browser: { enabled: true, internal: { enabled: true }, sidecar: { enabled: true },
        viewTargets: { enabled: true }, automation: { enabled: true } } },
    }) }),
  });
  await featureGate.refresh();
  const met = kind !== 'inline';
  const openFailed = kind === 'open failure' || kind === 'late open';
  const automationService = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({ transport: {
    ownsView: ({ viewId }) => open.has(viewId),
    // Open reported generation 1; an independent navigation committed before this step.
    getNavigationGeneration: () => 2,
    dispatchControlCommand: async () => { throw new Error('Unexpected Browser automation navigation'); },
    dispatchPageQuery: async query => {
      checks.push(query);
      const emulation = open.get(query.viewId)?.emulation;
      const passed = met && (kind !== 'sized suite' || retrying || emulation?.kind !== 'custom' || emulation.width !== phone.width);
      return { ok: true, data: { check: { met: passed, expected: 'visible', observed: passed ? 'visible' : 'missing' } } };
    },
  } }) });
  const runtimeActionExecute = createBrowserDaemonRuntimeActionExecutor({ control, featureGate,
    automation: createBrowserAutomationRoutes({ service: automationService }) });
  const action = {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
    buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) =>
      ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
    observeRun: async () => { throw new Error('Recorded Browser checks do not launch an Agent Run'); },
  };
  const automationRequestIds: string[] = [];
  const sessionInput = sessionInputBoundary();
  const run = (store: WorkflowRunStorageTestkit) => workflowDaemonProcess({ directory, storage: store, accountId: requester, sessionInput, action })({
    runId: store.run().id, attempt: 0, expectedRevision: store.run().revision, accountCurrentness: currentness,
    acceptedEnvelope: store.acceptedEnvelope()!,
  });
  const result = await run(storage).then(result => {
    for (const check of checks) {
      automationRequestIds.push(...automationService.getTimeline(check).entries.map(entry => entry.automationRequestId));
    }
    return result;
  });
  if (savedDesktopSuite) {
    try {
      expect(result).toMatchObject({ state: 'succeeded' });
      expect(commands.filter(command => command.kind === 'openView').map(command => command.emulation))
        .toEqual([singleSizeSuite ? phone : desktop]);
      if (singleSizeSuite) {
        const rows = storage.rows().map(({ index }) => openRowProgress(storage, index));
        expect(rows.flatMap(row => row.invocationPath.blockId === 'sizes' && row.frame?.source.kind === 'item'
          ? [row.frame.source.displayLabel] : [])).toEqual(['Phone']);
      }
    } finally { automationService.dispose(); }
    return;
  }
  if (sizedSuite) {
    try {
      const suiteOpens = commands.filter(command => command.kind === 'openView');
      expect(suiteOpens.map(command => command.emulation)).toEqual(kind === 'serial sizes' ? [phone, desktop]
        : expect.arrayContaining([phone, desktop]));
      expect(suiteOpens).toHaveLength(2);
      const summary = WorkflowRunAddressedSummariesResultV1Schema.parse(await owner.execute({
        actionId: WORKFLOW_RUN_SUMMARY_ACTION_ID_V1, input: { runIds: [runId] },
        context: { surface: 'rpc', authority: 'account_automation' },
      })).runSummaries[0];
      expect(summary?.memberResults?.map(({ blockId, row, outcome }) => [blockId, row, outcome])).toEqual([
        ['member', [{ blockId: 'sizes', index: 0 }], kind === 'serial sizes' ? 'passed' : 'failed'],
        ['member', [{ blockId: 'sizes', index: 1 }], 'passed'],
      ]);
      const rows = storage.rows().map(({ index }) => openRowProgress(storage, index));
      const labels = rows.flatMap(row => row.invocationPath.blockId === 'sizes' && row.frame?.source.kind === 'item'
        ? [row.frame.source.displayLabel] : []);
      expect(labels).toEqual(expect.arrayContaining(['Phone', '900 x 700']));
      expect(rows.filter(row => row.invocationPath.blockId === checkPage.id
        && row.invocationPath.scope.some(marker => marker.kind === 'iteration' && marker.blockId === 'sizes' && marker.index === 1))
        .map(row => row.invocationPath.scope.at(-1))).toEqual([
        { kind: 'iteration', blockId: 'data', index: 0 }, { kind: 'iteration', blockId: 'data', index: 1 },
      ]);
      if (kind === 'serial sizes') {
        expect(result).toMatchObject({ state: 'succeeded' });
        expect(order).toEqual(['390', 'close 390', '900', 'close 900']);
        expect(rows.filter(row => row.invocationPath.blockId === 'shared-reset')).toHaveLength(2);
      } else {
        expect(result).toMatchObject({ state: 'failed', reason: 'workflow_tests_failed' });
        await expect(owner.execute({
          actionId: 'workflow.run.start', input: { runId: retryRunId, source, inputs: { app_url: appUrl },
            testSelection: { kind: 'failed_in_run', runId } }, context,
        })).resolves.toMatchObject({ admission: 'created',
          testSelection: { tests: [{ blockId: 'member', scope: [{ kind: 'iteration', blockId: 'sizes', index: 0 }] }] } });
        retrying = true;
        await expect(run(retry)).resolves.toMatchObject({ state: 'succeeded' });
        expect(commands.slice(commands.indexOf(suiteOpens.at(-1)!) + 1).filter(command => command.kind === 'openView')
          .map(command => command.emulation)).toEqual([phone]);
      }
    } finally { automationService.dispose(); }
    return;
  }
  automationService.dispose();
  if (kind === 'size default' || kind === 'size override') {
    expect(commands.filter(command => command.kind === 'openView').map(command => command.emulation))
      .toEqual([kind === 'size default' ? phone : desktop]);
  }
  expect(result).toMatchObject(met && !openFailed ? { state: 'succeeded' } : { state: 'failed', reason: openFailed ? 'workflow_not_set_up' : 'workflow_tests_failed' });
  if (!met) expect(openRowProgress(storage, rowFor(storage, 'step_1')!).reason?.code).toBe('browser_check_not_met');
  const opens = commands.filter(command => command.kind === 'openView');
  const closes = commands.filter(command => command.kind === 'closeView');
  expect(opens).toHaveLength(kind === 'suite' ? 3 : kind === 'saved' ? 2 : 1);
  expect(opens[0]!.viewId).toBe(runId);
  const sessions = [...new Set(opens.map(command => command.browserSessionId))];
  expect(sessions).toHaveLength(kind === 'suite' ? 3 : 1);
  expect(sessions.every(sessionId => readBrowserSurfaceSessionAccountIdV1(sessionId) === requester)).toBe(true);
  expect(closes.map(command => command.viewId)).toEqual(kind === 'suite'
    ? [opens[1]!.viewId, opens[2]!.viewId, runId] : kind === 'saved'
      ? [runId, 'popup', 'authored-view'] : kind === 'open failure' ? [] : [runId]);
  expect(purge.mock.calls.map(([{ sessionId }]) => sessionId).toSorted()).toEqual(sessions.toSorted());
  expect(closedAtPurge).toEqual(sessions.map(() => true));
  for (const sessionId of sessions) {
    await expect(fsPromises.stat(profiles.resolveProfileDirectory(deriveSessionBrowserProfileId(sessionId))))
      .rejects.toMatchObject({ code: 'ENOENT' });
  }
  expect(open.size).toBe(0);
  expect(engines.size).toBe(0);
  expect(openWhenRulesStopped).toEqual([]);
  expect(lateAnswer).toBe(kind === 'late open');
  const checkedOpens = openFailed ? [] : kind === 'suite' ? opens.slice(1) : opens.slice(0, 1);
  expect(checks.map(check => [check.browserSessionId, check.viewId, check.navigationGeneration])).toEqual(checkedOpens
    .map(command => [command.browserSessionId, command.viewId, 2]));
  if (!openFailed && kind !== 'helper') {
    expect(rulesSet.mock.calls.map(([id]) => id)).toEqual(checks.map(check => check.browserSessionId));
  }
  const requests = [...commands.map(command => command.commandId), ...automationRequestIds];
  expect(new Set(requests).size).toBe(requests.length);
});

it.each(['refusal before verdict reply', 'refusal after verdict reply', 'Stop', 'shutdown'] as const)(
  'settles a retained answer recording with the Workflow verdict (%s)', async ordering => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const childId = randomUUID();
    const browserSessionId = workflowBrowserSessionId(runId, accountId);
    const origin = 'http://localhost:43719';
    const file = 'answers.har';
    const definition: WorkflowDefinitionV1 = {
      version: 1, purpose: 'suite', inputs: [], defaults: retainedConversationDefaults(), blocks: [
        { kind: 'group', id: 'setup', purpose: 'setup', body: [{
          kind: 'action', id: 'prepare', actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, input: {
            rules: { kind: 'literal', value: { v: 1, services: [{
              id: 'outside', name: 'Outside', mode: 'passThrough', origins: [origin],
              record: { file, expectedHash: 'absent' },
            }] } },
          },
        }] },
        { kind: 'workflow', id: 'member', workflowRef: childId, input: {}, onFailure: { then: 'continue' } },
      ],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, sourceArtifactId: randomUUID(), definition, directory,
      readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childId ? {
        sourceKey: childId, definitionId: childId, revision: { headerVersion: 1, bodyVersion: 1 },
        definition: { version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(), blocks: [step('request')] },
      } : null,
    });
    const home = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const execution = new AbortController();
    const worker = new AbortController();
    const claimSignal = AbortSignal.any([execution.signal, worker.signal]);
    const rules = createBrowserRequestRulesOwner({ isOpen: () => false, stop: async () => {} });
    const control = createBrowserDaemonControlRoutes({
      broker: createBrowserDaemonControlBroker(), requestRules: rules,
      saveReviewedHar: (review, context) => {
        expect(home.run().state).toBe('succeeded');
        if (ordering === 'refusal after verdict reply') execution.abort();
        if (ordering === 'shutdown') worker.abort();
        return writeReviewedHar({ ...review, rootPath: directory, signal: context.signal });
      },
    });
    const runtimeActionExecute = createBrowserDaemonRuntimeActionExecutor({
      control, featureGate: { isEnabled: () => true, refresh: async () => {} },
    });
    const sessionInput = sessionInputBoundary({}, { onObserve: async () => {
      const recording = rules.forBrowser(browserSessionId)?.recording;
      if (!recording) throw new Error('Expected the setup action to retain an answer recording');
      const page = { targetId: 'target', sessionId: 'cdp' };
      let events: ((event: BrowserSidecarCdpEventNotification) => void) | undefined;
      let beforeNavigation: Parameters<NonNullable<BrowserSidecarContextCaptureSurface['subscribeBeforeNavigation']>>[0] | undefined;
      const capture = {
        resolvePageHandle: () => null,
        transport: { dispatchPageCommand: async () => ({ body: 'answer', base64Encoded: false }) },
        subscribeViewLifecycle: () => () => {},
        subscribeBeforeNavigation: (listener: NonNullable<typeof beforeNavigation>) => {
          beforeNavigation = listener;
          return () => { beforeNavigation = undefined; };
        },
        subscribeCdpEvents: (listener: NonNullable<typeof events>) => {
          events = listener;
          return () => { events = undefined; };
        },
      } satisfies BrowserSidecarContextCaptureSurface;
      const close = await recording.har.attach({ capture, matches: url => new URL(url).origin === origin,
        resolveInputControl: () => undefined });
      await beforeNavigation?.({ browserSessionId, viewId: 'view' }, page, {});
      events?.({ sessionId: page.sessionId, method: 'Network.requestWillBeSent', params: {
        requestId: 'request', timestamp: 1, wallTime: 1, request: { url: origin + '/outside', method: 'GET' },
      } });
      events?.({ sessionId: page.sessionId, method: 'Network.responseReceived', params: {
        requestId: 'request', response: { status: 200, headers: {} },
      } });
      events?.({ sessionId: page.sessionId, method: 'Network.loadingFinished', params: { requestId: 'request', timestamp: 2 } });
      await close();
      await recording.browserClosed(recording.har.count());
    } });
    const storage: Pick<WorkflowRunStorageTestkit, 'execute'> = {
      execute: async (...args) => {
        const [operation] = args;
        if (operation.operation !== 'transition' || operation.state !== 'succeeded') return home.execute(...args);
        expect(openRowProgress(home, rowFor(home, '$root')!).answerRecording).toMatchObject({ status: 'recording', count: 1 });
        if (ordering === 'Stop') {
          home.requestControl('cancelled');
          execution.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        }
        const verdict = await home.execute(...args);
        if (ordering === 'refusal before verdict reply') {
          expect(home.run().state).toBe('succeeded');
          execution.abort();
        }
        return verdict;
      },
    };
    const result = await workflowDaemonProcess({ directory, storage, sessionInput, action: {
      executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
      observeRun: async () => { throw new Error('Preparing a Browser does not launch a Run'); },
    } })({ runId, attempt: 0, expectedRevision: home.run().revision, acceptedEnvelope, accountCurrentness: currentness,
      signal: claimSignal, storageSignal: worker.signal });

    const state = ordering === 'Stop' ? 'cancelled' : 'succeeded';
    expect(result).toMatchObject({ state });
    expect(home.run().state).toBe(state);
    if (ordering === 'shutdown') expect(worker.signal.aborted).toBe(true);
    const bytes = readFile(join(directory, file), 'utf8');
    if (ordering === 'Stop' || ordering === 'shutdown') {
      await expect(bytes).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      expect(JSON.parse(await bytes).log.entries).toHaveLength(1);
      expect(openRowProgress(home, rowFor(home, '$root')!).answerRecording).toMatchObject({
        status: 'saved', file, serviceId: 'outside', count: 1,
      });
    }
  },
);

it.each(['mixed', 'setup only', 'loop', 'parallel', 'shared', 'thrown', 'standalone', 'reclaimed', 'cancelled', 'stopped'] as const)(
  'settles prepared Browser misses at the owning test boundary (%s)', async scenario => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const nextRunId = randomUUID();
    const definitionId = randomUUID();
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const retry = createWorkflowRunStorageTestkit({ runId: nextRunId, machineId, origin: { kind: 'direct' } });
    const origin = 'http://localhost:43719';
    const address = origin + '/after';
    const message = 'Outside · GET ' + address;
    const browserIds = { missing: 'missing-browser', both: 'both-browser', shared: 'shared-browser' } as const;
    const prepare = (id: keyof typeof browserIds) => ({
      kind: 'action' as const, id: 'prepare-' + id, actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set,
      input: {
        browserSessionId: { kind: 'literal' as const, value: browserIds[id] },
        rules: { kind: 'literal' as const, value: { v: 1, services: [{ id: 'outside', name: 'Outside',
          mode: 'answers', origins: [origin], answers: [] }] } },
      },
    });
    const test = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
      version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(), blocks,
    });
    const children = {
      green: test([step('green-check')]),
      red: test([step('red-check')]),
      missing: test([prepare('missing'), step('missing-check')]),
      both: test([prepare('both'), step('both-check')]),
    };
    const childRefs = { green: randomUUID(), red: randomUUID(), missing: randomUUID(), both: randomUUID() };
    const member = (id: keyof typeof children) => ({
      kind: 'workflow' as const, id, workflowRef: childRefs[id], input: {}, onFailure: { then: 'continue' as const },
    });
    const membersInOrder = [member('green'), member('red'), member('missing'), member('both')];
    const blocks: WorkflowDefinitionV1['blocks'] = scenario === 'loop' ? [{
      kind: 'loop', id: 'matrix', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [member('missing')],
    }] : scenario === 'parallel' ? [{
      kind: 'parallel', id: 'lanes', maxConcurrent: 2, failurePolicy: 'collect_outcomes',
      branches: [{ id: 'left', blocks: [member('missing'), step('release')] }, { id: 'right', blocks: [member('both')] }],
    }] : scenario === 'shared' || scenario === 'thrown' ? [
      { kind: 'group', id: 'setup', purpose: 'setup', body: [prepare('shared'), step('shared-request')] },
      scenario === 'shared' ? member('green') : step('red-check'),
    ] : scenario === 'setup only' ? [member('green'), member('missing')]
      : scenario === 'cancelled' ? [member('missing'), member('red'), {
        kind: 'wait', id: 'held', document: { text: 'Stop here', references: [], attachments: [] },
      }]
      : scenario === 'stopped' ? [member('missing'), member('red'), prepare('shared'), step('shared-request')]
      : scenario === 'reclaimed' ? [...membersInOrder.slice(0, -1), step('restart-check'), member('both')]
      : membersInOrder;
    const definition: WorkflowDefinitionV1 = scenario === 'standalone' ? children.missing
      : { ...test(blocks), purpose: 'suite',
        ...(scenario === 'cancelled' ? { alwaysAtEnd: [step('cleanup')] } : {}) };
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage: { execute: async (operation, options) =>
        await (operation.runId === nextRunId ? retry : storage).execute(operation, options) },
      definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Prepared Browser suite' } }) },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
        readWorkflowDefinition: async ref => {
          if (ref.kind !== 'artifact') return null;
          const id = (Object.keys(children) as Array<keyof typeof children>).find(id => member(id).workflowRef === ref.artifactId);
          return id ? { sourceKey: ref.artifactId, definitionId: ref.artifactId, revision, definition: children[id] } : null;
        },
      } }),
      admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }) }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
    const source = { kind: 'saved', definitionId, revision } as const;
    await owner.execute({ actionId: 'workflow.run.start', input: { runId, source }, context });

    // The managed process and its network request are the only Browser boundary fixtures.
    const open = new Set<string>();
    const rules = createBrowserRequestRulesOwner({ isOpen: id => open.has(id), stop: async id => { open.delete(id); } });
    const control = createBrowserDaemonControlRoutes({ broker: createBrowserDaemonControlBroker(), requestRules: rules });
    const featureGate = createBrowserDaemonFeatureGate({
      env: { NODE_ENV: 'test' },
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { browser: { enabled: true, internal: { enabled: true }, sidecar: { enabled: true },
          viewTargets: { enabled: true }, automation: { enabled: true } } },
      }) }),
    });
    await featureGate.refresh();
    const runtimeActionExecute = createBrowserDaemonRuntimeActionExecutor({ control, featureGate });
    const action = {
      executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
      buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) =>
        ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
      observeRun: async () => { throw new Error('Preparing a Browser does not launch a Run'); },
    };
    let iteration = 0;
    const restart = new AbortController();
    const stop = new AbortController();
    const rightOpened = Promise.withResolvers<void>();
    const rightMayRequest = Promise.withResolvers<void>();
    const sessionInput = sessionInputBoundary({ 'red-check': 'failed', ...(scenario === 'parallel' ? {} : { 'both-check': 'failed' }) }, {
      onObserve: async label => {
        if (label === 'restart-check' && !restart.signal.aborted) {
          restart.abort(new Error('simulated_daemon_restart'));
          restart.signal.throwIfAborted();
        }
        if (label === 'release') {
          expect.soft([...open]).toEqual([browserIds.both]);
          rightMayRequest.resolve();
          return;
        }
        const id = label === 'missing-check' ? browserIds.missing : label === 'both-check' ? browserIds.both
          : label === 'shared-request' ? browserIds.shared : undefined;
        if (!id) return;
        const policy = rules.forBrowser(id);
        expect(policy).toBeDefined();
        open.add(id);
        if (scenario === 'parallel') {
          if (id === browserIds.both) {
            rightOpened.resolve();
            await rightMayRequest.promise;
          } else await rightOpened.promise;
        }
        if (scenario === 'loop' && iteration++ === 1 || scenario === 'parallel' && id === browserIds.both) return;
        expect(policy!.answerRequest({ method: 'GET', address: address + '?ignored=fixture' })).toEqual({ kind: 'block' });
        if (scenario === 'stopped' && id === browserIds.shared && !stop.signal.aborted) {
          storage.requestControl('cancel_requested');
          stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        }
      },
    });
    const claim = { runId, attempt: 0, expectedRevision: storage.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()! };
    const run = (options?: { attempt?: number; signal?: AbortSignal }) =>
      workflowDaemonProcess({ directory, storage, sessionInput, action })({
        ...claim, expectedRevision: storage.run().revision, ...options,
      });
    if (scenario === 'reclaimed') {
      await expect(run({ signal: restart.signal })).rejects.toThrow();
      expect(restart.signal.aborted).toBe(true);
      expect.soft(rowFor(storage, 'missing')).toMatchObject({ lifecycle: 'failed' });
      expect(rowFor(storage, 'both')).toBeUndefined();
    }
    if (scenario === 'cancelled') {
      await expect(run()).resolves.toMatchObject({ state: 'waiting_for_review' });
      storage.requestControl('cancel_requested');
      await storage.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: storage.run().revision,
        state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
    }
    const reason = ['shared', 'standalone', 'thrown'].includes(scenario) ? 'browser_request_unanswered'
      : scenario === 'setup only' || scenario === 'loop' || scenario === 'parallel' ? 'workflow_not_set_up' : 'workflow_tests_failed';
    const state = scenario === 'cancelled' || scenario === 'stopped' ? 'cancelled' : 'failed';
    const result = await run(scenario === 'cancelled' ? { attempt: 1 } : scenario === 'stopped' ? { signal: stop.signal } : undefined);
    expect.soft(result).toMatchObject({ state, reason,
      ...(['shared', 'standalone', 'thrown', 'stopped'].includes(scenario) ? { reasonMessage: message } : {}) });
    expect.soft([...open]).toEqual([]);
    await expect.soft(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context }))
      .resolves.toMatchObject({ run: { state, ...(state === 'failed' ? { errorCode: reason } : {}) } });
    if (state === 'cancelled' || scenario === 'shared' || scenario === 'thrown' || scenario === 'standalone') {
      const root = rowFor(storage, '$root')!;
      await expect.soft(owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: root.id }, context }))
        .resolves.toMatchObject({ invocation: { index: { lifecycle: state }, progress: {
          reason: { code: reason, ...(scenario === 'cancelled' ? {} : { message }) },
        } } });
    }
    if (scenario === 'thrown') {
      expect.soft(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['shared-request']);
      const row = rowFor(storage, 'red-check')!;
      await expect.soft(owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: row.id }, context }))
        .resolves.toMatchObject({ invocation: { index: { lifecycle: 'failed' }, progress: {
          reason: { code: 'browser_request_unanswered', message },
        } } });
    }
    const members = scenario === 'loop' ? [
      { blockId: 'missing', row: [{ blockId: 'matrix', index: 0 }], outcome: 'not_set_up' },
      { blockId: 'missing', row: [{ blockId: 'matrix', index: 1 }], outcome: 'passed' },
    ] : scenario === 'parallel' ? [{ blockId: 'missing', outcome: 'not_set_up' }, { blockId: 'both', outcome: 'passed' }]
      : scenario === 'shared' ? [{ blockId: 'green', outcome: 'passed' }]
      : scenario === 'setup only' ? [{ blockId: 'green', outcome: 'passed' }, { blockId: 'missing', outcome: 'not_set_up' }]
      : scenario === 'mixed' || scenario === 'reclaimed' ? [
        { blockId: 'green', outcome: 'passed' }, { blockId: 'red', outcome: 'failed' },
        { blockId: 'missing', outcome: 'not_set_up' }, { blockId: 'both', outcome: 'failed' },
      ] : undefined;
    if (members) {
      await expect.soft(owner.execute({ actionId: 'workflow.run.summaries', input: { runIds: [runId] },
        context: { surface: 'rpc', authority: 'account_automation' } }))
        .resolves.toMatchObject({ runSummaries: [{ memberResults: members }] });
    }
    for (const [id, code] of [['missing', 'browser_request_unanswered'], ['both', 'workflow_tests_failed']] as const) {
      if (!members?.some(item => item.blockId === id && item.outcome !== 'passed')) continue;
      const row = rowFor(storage, id)!;
      await expect.soft(owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: row.id }, context }))
        .resolves.toMatchObject({ invocation: { index: { lifecycle: 'failed' }, progress: { reason: { code, message } } } });
    }
    if (scenario === 'setup only') {
      await expect(owner.execute({ actionId: 'workflow.run.start', input: { runId: nextRunId, source,
        testSelection: { kind: 'failed_in_run', runId } }, context })).resolves.toMatchObject({
        testSelection: { tests: [{ blockId: 'missing', scope: [] }] },
      });
    }
  },
);

it.each([
  ['test', false, 'failed'],
  ['test', true, 'succeeded'],
  [undefined, false, 'succeeded'],
] as const)('settles a browser check with purpose %s and expectation met %s', async (purpose, met, state) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const actionId = 'browser.automation.check';
  const request = {
    v: 1, automationRequestId: 'check-request', browserSessionId: 'browser-session', viewId: 'view',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: runId },
    actionKind: 'check', payload: { locator: 'text=Ready', expect: { kind: 'visible' } },
  };
  const check = { met, expected: 'visible', observed: met ? 'visible' : 'missing' };
  const browserResult = {
    v: 1, automationRequestId: request.automationRequestId, status: 'succeeded', durationMs: 1,
    adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
    navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0,
    check,
  };
  const definition: WorkflowDefinitionV1 = {
    version: 1, ...(purpose ? { purpose } : {}), inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'action', id: 'check', actionId,
      input: Object.fromEntries(Object.entries(request).map(([key, value]) => [key, { kind: 'literal', value }])) }],
    alwaysAtEnd: [step('cleanup')],
  };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const sessionInput = sessionInputBoundary();
  const runtimeActionExecute = vi.fn(async () => browserResult);
  const coordinate = workflowDaemonProcess({ directory, storage, sessionInput, action: {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
    observeRun: async () => { throw new Error('A browser check does not launch a Run'); },
  } });
  const result = await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
    accountCurrentness: currentness, acceptedEnvelope });

  expect(runtimeActionExecute).toHaveBeenCalledOnce();
  expect(sessionInput.enqueue.mock.calls.map(([input]) => leafLabel(input.text))).toEqual(['cleanup']);
  expect.soft(result).toMatchObject(state === 'failed' ? { state, reason: 'workflow_tests_failed' } : { state });
  const row = rowFor(storage, 'check')!;
  expect.soft(row.lifecycle).toBe(state === 'failed' ? 'failed' : 'completed');
  const progress = openRowProgress(storage, row);
  expect.soft(progress.result).toMatchObject({ check });
  expect(progress.reason?.code).toBe(state === 'failed' ? 'browser_check_not_met' : undefined);
});

it('keeps runtime backtest operands out of plaintext invocation history and agent inspection through Retry and Replay', async () => {
  const { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const directory = await projectDirectory();
  const day = 86_400_000;
  const to = 80 * day;
  const privateOperand = 'synthetic-runtime-reading-operand';
  const source = { action: { pluginId: 'example.dispatch-board', localId: 'read-series' },
    inputs: { connection: { password: privateOperand } }, measure: 'dispatched', unit: 'parcels', subject: 'east',
    granularity: 'day', rangeInput: 'window' };
  const definition: WorkflowDefinitionV1 = { version: 1, defaults: retainedConversationDefaults(),
    inputs: [{ name: 'selectedSource', valueType: 'json', required: true }], blocks: [
      { kind: 'action', id: 'backtest', actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, input: {
        source: { kind: 'input', name: 'selectedSource' }, previewTo: { kind: 'literal', value: to },
        kind: { kind: 'literal', value: 'threshold' }, seasonality: { kind: 'literal', value: 'none' },
        direction: { kind: 'literal', value: 'above' }, threshold: { kind: 'literal', value: 25 },
      } },
    ],
  };
  const originalId = randomUUID();
  const replayId = randomUUID();
  const artifactId = 'selected-source-workflow';
  const original = createWorkflowRunStorageTestkit({ runId: originalId, machineId, origin: { kind: 'direct' } });
  const replay = createWorkflowRunStorageTestkit({ runId: replayId, machineId, origin: { kind: 'direct' } });
  const storage = { execute: (operation: Parameters<WorkflowRunStorageTestkit['execute']>[0],
    options?: Parameters<WorkflowRunStorageTestkit['execute']>[1]) => {
    const runId = operation.operation === 'list' ? operation.request.runId : 'runId' in operation ? operation.runId : undefined;
    return (runId === replayId ? replay : original).execute(operation, options);
  } };
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage,
    definitions: { get: async () => ({ definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Selected-source reading' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    observeRecovery: ({ run, progress }) => observeWorkflowInvocationRecoveryEvidence({
      runId: run.id, machineId, progress, credentials: { token: 'token', encryption: null },
      getRun: async () => { throw new Error('Backtest must not launch a separate Run'); },
    }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const person = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner });
  const operands: unknown[] = [];
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(), workflowAction: actions,
    // This is the backtest's one call to the external reading provider.
    invokeContributedAction: async request => {
      operands.push(request.input);
      if (operands.length === 1) return { ok: false, errorCode: 'action_failed', error: 'action_failed' };
      return { ok: true, result: { kind: 'series', measure: 'dispatched', unit: 'parcels', subject: 'east',
        period: { from: 44 * day, to }, series: { periods: [{ period: { from: to - day, to }, value: 40 }],
          provenance: { queryRef: 'east', completeness: { complete: true } } } } };
    },
  });
  const claim = (kit: WorkflowRunStorageTestkit, attempt: number) => ({
    runId: kit.run().id, attempt, expectedRevision: kit.run().revision,
    accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
  });
  const execute = (kit: WorkflowRunStorageTestkit, attempt: number) => workflowDaemonProcess({
    directory, storage: kit, action: { executor,
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), serverId: 'server-1',
        runtimeAccountId: accountId, bypassApprovals: true, actionCaller: { kind: 'host' } }),
      observeRun: async () => { throw new Error('Backtest must not launch a separate Run'); },
    },
  })(claim(kit, attempt));

  const start = (runId: string, from?: string) => actions({
    actionId: 'workflow.run.start', context: person,
    input: { runId, source: { kind: 'inline', definition,
      ...(from ? { replay: { runId: from } } : { sourceArtifactId: artifactId }) },
      ...(from ? {} : { inputs: { selectedSource: source } }),
    },
  });
  const assertHistory = async (kit: WorkflowRunStorageTestkit, lifecycle: 'completed' | 'failed') => {
    const row = kit.rows().map(({ index }) => index).find(index =>
      index.lifecycle === lifecycle && openRowProgress(kit, index).invocationPath.blockId === 'backtest')!;
    expect(row.lifecycle).toBe(lifecycle);
    const progress = openRowProgress(kit, row);
    expect(progress.execution).toMatchObject({ kind: 'action', input: { source: { subject: 'east' } } });
    expect.soft(JSON.stringify(progress)).not.toContain(privateOperand);
    const inspected = await executor.execute('workflow.run.invocations.get', { runId: kit.run().id, invocationId: row.id },
      { surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId,
        callerPermissionMode: 'safe-yolo', actionCaller: { kind: 'host' }, bypassApprovals: true });
    expect(inspected).toMatchObject({ ok: true, result: { invocation: { index: { id: row.id, lifecycle } } } });
    expect.soft(JSON.stringify(inspected)).not.toContain(privateOperand);
    return row;
  };
  await expect(start(originalId)).resolves.toMatchObject({ admission: 'created' });
  await expect(execute(original, 0)).resolves.toMatchObject({ state: 'interrupted' });
  const failed = await assertHistory(original, 'failed');
  await expect(start(replayId, originalId)).resolves.toMatchObject({ admission: 'created' });
  await expect(execute(replay, 0)).resolves.toMatchObject({ state: 'succeeded' });
  await assertHistory(replay, 'completed');

  const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await actions({
    actionId: 'workflow.run.invocations.get', input: { runId: originalId, invocationId: failed.id }, context: person,
  }));
  const retry = details.invocation.recoveryAvailability?.retry;
  expect(retry).toMatchObject({ kind: 'available' });
  if (retry?.kind !== 'available') throw new Error('Backtest could not be retried');
  await expect(actions({ actionId: 'workflow.run.invocations.retry', context: person,
    input: { runId: originalId, expectedRevision: original.run().revision, invocation: { recordId: failed.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' } },
  })).resolves.toMatchObject({ disposition: 'accepted' });
  // Supply the worker with its next Home claim after the real Retry mutation.
  await original.execute({ operation: 'transition', runId: originalId, parentAttempt: 1,
    expectedRevision: original.run().revision, state: 'claimed', checkpointEnvelope: original.checkpointEnvelope()! });
  await expect(execute(original, 1)).resolves.toMatchObject({ state: 'succeeded' });
  await assertHistory(original, 'completed');

  expect(operands).toEqual(Array.from({ length: 3 }, () => ({
    connection: { password: privateOperand }, window: { from: 44 * day, to },
  })));
});

it('starts the unassigned locator repair in a fresh Codex Session for the Run requester', async () => {
  const { WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1,
    WORKFLOW_RUN_START_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const { ExternalActionTargetV1Schema } = await import('@happier-dev/protocol/actions/externalActionTargetV1');
  const { workflowLocatorRepairSearchRunIdV1 } = await import('@happier-dev/protocol/workflows/workflowLocatorRepairV1');
  const directory = await projectDirectory();
  const runId = randomUUID();
  const searchId = workflowLocatorRepairSearchRunIdV1(runId);
  const definitionId = randomUUID();
  const testId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const request = { v: 1, automationRequestId: 'old-save', browserSessionId: 'ledger', viewId: 'ledger',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: runId },
    actionKind: 'click', timeoutMs: 1000, payload: { locator: { kind: 'css', selector: '#save' } } };
  const test: WorkflowDefinitionV1 = { version: 1, purpose: 'test', inputs: [], defaults: {}, blocks: [{
    kind: 'action', id: 'save', actionId: 'browser.automation.click',
    input: Object.fromEntries(Object.entries(request).map(([field, value]) => [field, { kind: 'literal', value }])),
  }] };
  const definition: WorkflowDefinitionV1 = { ...test, purpose: 'suite', blocks: [
    { kind: 'workflow', id: 'test', workflowRef: testId, input: {} },
  ] };
  const saved = { definitionId, revision, definition, metadata: { title: 'Ledger' }, access: 'owner' as const };
  const project = { machineId, directory };
  const requester = { serverId: 'home', accountId: 'ledger-requester' };
  const context = { surface: 'ui' as const, authority: 'present_user' as const, bypassApprovals: true,
    runtimeAccountId: requester.accountId,
    callerPermissionMode: 'safe-yolo' as const, externalActionTarget: { kind: 'machine' as const, machineId, project },
    actionRequestAttributionV1: { requestRef: 'ledger-repair', requester, persona: { serverId: 'home', sessionId: 'author-session' }, origin: null } };
  const codex = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
  const red = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const search = createWorkflowRunStorageTestkit({ runId: searchId, machineId, origin: { kind: 'direct' } });
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: async (operation, options) => {
      const id = operation.operation === 'list' ? operation.request.runId : 'runId' in operation ? operation.runId : undefined;
      return (id === searchId ? search : red).execute(operation, options);
    } },
    definitions: { get: async () => saved },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async ({ context: startContext }) => ({ effects: {
      resolveTargetAvailability: async () => true,
      readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === testId
        ? { definition: test, sourceKey: testId } : null,
      readScheduledRoleManagedDefaults: async () => ({
        personalProjectDefaults: { defaultAgentTarget:
          startContext.actionRequestAttributionV1?.requester?.accountId === requester.accountId ? codex : agentTarget },
      }),
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: directory } } }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner });
  let canOpenSavedTest = false;
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    workflowAction: actions,
    executeOrdinaryChildAction: async ({ actionId, input, context: childContext }) => {
      ExternalActionTargetV1Schema.parse(childContext.externalActionTarget);
      if (actionId === WORKFLOW_DEFINITION_GET_ACTION_ID_V1) {
        expect(childContext.actionRequestAttributionV1?.requester).toEqual(requester);
        if (!canOpenSavedTest) return { ok: false, errorCode: 'run_access_denied', error: 'run_access_denied' };
        return { ok: true, result: input.definitionId === testId ? { ...saved, definitionId: testId, definition: test } : saved };
      }
      if (actionId !== WORKFLOW_RUN_START_ACTION_ID_V1) throw new Error('Unexpected repair Action');
      return { ok: true, result: await owner.execute({ actionId, input: WorkflowRunStartRequestV1Schema.parse(input), context: childContext }) };
    },
    runtimeActionExecute: async () => ({
      v: 1, automationRequestId: request.automationRequestId, status: 'failed', errorCode: 'selector_not_found', durationMs: 1,
      adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
      navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0,
    }),
  });
  const claim = (storage: WorkflowRunStorageTestkit) => ({ runId: storage.run().id, attempt: 0,
    expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()! });
  await owner.execute({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1, context,
    input: { runId, source: { kind: 'inline', sourceArtifactId: definitionId, definition }, executionTarget: { kind: 'session' } } })
    .catch(error => { throw new Error(JSON.stringify(error)); });
  await expect(workflowDaemonProcess({ directory, storage: red, action: { executor,
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
    observeRun: async () => { throw new Error('The Browser click does not start a Run'); },
  } })(claim(red))).resolves.toMatchObject({ state: 'failed' });
  const occurrence = rowFor(red, 'save')!;
  expect(openRowProgress(red, occurrence).reason?.code).toBe('selector_not_found');
  const input = { runId, occurrences: [occurrence.id] };
  await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, {
    ...context, runtimeAccountId: accountId,
    actionRequestAttributionV1: { ...context.actionRequestAttributionV1, requester: { ...requester, accountId } },
  })).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
  await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, context))
    .resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
  canOpenSavedTest = true;
  const started = await executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, context);
  if (!started.ok) throw new Error(JSON.stringify(started));
  expect(started.result).toMatchObject({ run: { id: searchId } });

  const launch = vi.fn(raw => SpawnDaemonSessionRequestSchema.parse(raw));
  sessionReadiness.start = raw => {
    launch(raw);
    return { type: 'success', sessionId: 'codex-search', sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
    } };
  };
  const searchInput = sessionInputBoundary({}, { sessionId: 'codex-search' });
  searchInput.observe.mockImplementation(async request => {
    await request.onInputMaterialized?.(Date.now());
    return { ok: true, sessionId: request.sessionId, localId: request.localId,
      result: { kind: 'final_text', text: JSON.stringify({ repairs: [{ occurrence: occurrence.id, noRepair: 'No replacement.' }] }) } };
  });
  await expect(workflowDaemonProcess({ directory, storage: search, sessionInput: searchInput })(claim(search)))
    .resolves.toMatchObject({ state: 'succeeded' });
  expect(launch.mock.results.map(result => result.value)).toEqual([
    expect.objectContaining({ backendTarget: expect.objectContaining({ backendId: 'codex' }), permissionMode: 'read-only' }),
  ]);
});

it.each([
  ['failed', 'selector_not_found', false],
  ['failed', 'selector_ambiguous', true],
  ['timed_out', 'timed_out', false],
  ['stale', 'stale_navigation', false],
  ['policy_denied', 'blocked_by_policy', false],
  ['unsupported', 'unsupported_action', false],
] as const)('settles a Browser click with status %s and reason %s (continue: %s)', async (status, errorCode, continueOnFailure) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const actionId = 'browser.automation.click';
  const request = {
    v: 1, automationRequestId: 'check-request', browserSessionId: 'browser-session', viewId: 'view',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: runId },
    actionKind: 'click', timeoutMs: 1000, payload: { locator: 'text=Save filter' },
  };
  const browserResult = {
    v: 1, automationRequestId: request.automationRequestId, status, errorCode, durationMs: 1,
    adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
    navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0,
  };
  const definition: WorkflowDefinitionV1 = {
    version: 1, ...(continueOnFailure ? {} : { purpose: 'test' as const }), inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'action', id: 'click', actionId,
      ...(continueOnFailure ? { onFailure: { then: 'continue' as const } } : {}),
      input: Object.fromEntries(Object.entries(request).map(([key, value]) => [key, { kind: 'literal', value }])) }],
    alwaysAtEnd: [step('cleanup')],
  };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const sessionInput = sessionInputBoundary();
  const runtimeActionExecute = vi.fn(async () => browserResult);
  const coordinate = workflowDaemonProcess({ directory, storage, sessionInput, action: {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
    observeRun: async () => { throw new Error('A browser click does not launch a Run'); },
  } });
  const result = await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
    accountCurrentness: currentness, acceptedEnvelope });

  expect(runtimeActionExecute).toHaveBeenCalledOnce();
  expect(sessionInput.enqueue.mock.calls.map(([input]) => leafLabel(input.text))).toEqual(['cleanup']);
  expect.soft(result).toMatchObject({ state: continueOnFailure ? 'succeeded' : 'failed' });
  const row = rowFor(storage, 'click')!;
  expect.soft(row.lifecycle).toBe('failed');
  const progress = openRowProgress(storage, row);
  expect.soft(progress.result).toMatchObject({ status, errorCode });
  expect(progress.reason?.code).toBe(errorCode);
});

it.each([
  ['mixed tests', 'plain'], ['mixed tests', 'e2ee'],
  ['shared setup', 'plain'], ['shared setup', 'e2ee'],
  ['loop', 'plain'], ['cleanup only', 'plain'], ['inline cleanup only', 'plain'],
  ['empty selection', 'plain'], ['standalone', 'plain'], ['standalone empty', 'plain'],
  ['passed', 'plain'], ['stopped before a step', 'plain'],
] as const)(
  'settles and reopens the authored QA result: %s (%s)', async (scenario, mode) => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const childRefs = { red: randomUUID(), unready: randomUUID(), green: randomUUID() };
    const child = (id: keyof typeof childRefs) => ({
      kind: 'workflow', id, workflowRef: childRefs[id], input: {}, onFailure: { then: 'continue' },
    } as const);
    const test = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
      version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(), blocks,
    });
    const checkTitle = 'Private authored check H4';
    const setupTitle = 'Private authored setup step H4';
    const setup = { kind: 'group', id: 'setup', purpose: 'setup', body: [step('readiness', { name: setupTitle })] } as const;
    const children = {
      red: test([step('check', { name: checkTitle })]),
      unready: test([setup, step('unreached')]),
      green: test([step('green')]),
    };
    const blocks: WorkflowDefinitionV1['blocks'] = scenario === 'mixed tests' ? [child('red'), child('unready'), child('green')]
      : scenario === 'shared setup' ? [setup, child('green')]
      : scenario === 'loop' ? [{ kind: 'loop', id: 'loop',
        repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [child('red')] }]
      : scenario === 'empty selection' ? [{ ...child('green'), onlyWhen: {
        kind: 'compare', operator: 'eq', left: { kind: 'literal', value: 1 }, right: { kind: 'literal', value: 2 },
      } }]
      : [child('green')];
    const cleanup = step('cleanup');
    const definition: WorkflowDefinitionV1 = scenario === 'standalone' ? children.red
      : scenario === 'passed' || scenario === 'stopped before a step' ? children.green
      : scenario === 'standalone empty' ? { ...test([{ ...step('unreached'), runWhen: 'failure' }]), alwaysAtEnd: [cleanup] }
      : scenario === 'inline cleanup only' ? { ...test([...blocks, { ...cleanup, runWhen: 'always' }]), purpose: 'suite' }
      : { ...test(blocks), purpose: 'suite', alwaysAtEnd: [cleanup] };
    const keyFixture = await createDirectRunKeyFixture(mode);
    const { runCrypto, keyCensus } = await keyFixture.prepare(runId, 3);
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, runCrypto,
      readWorkflowDefinition: async ref => {
        if (ref.kind !== 'artifact') return null;
        const key = (Object.keys(childRefs) as Array<keyof typeof childRefs>).find(key => childRefs[key] === ref.artifactId);
        return key ? { sourceKey: ref.artifactId, definition: children[key] } : null;
      },
    });
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
    const readSummary = async (storagePort: Parameters<typeof createWorkflowRunActionOwner>[0]['storage'] = storage) => await createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage: storagePort, definitions: { get: vi.fn() },
      resolveEncryption: async () => keyFixture.encryption,
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    }).execute({ actionId: 'workflow.run.summaries', input: { runIds: [runId] },
      context: { surface: 'rpc', authority: 'account_automation' } });
    if (scenario === 'stopped before a step') {
      await storage.execute({ operation: 'cancel', runId, expectedRevision: storage.run().revision });
      expect(storage.run().state).toBe('cancelled');
      expect(storage.rows()).toEqual([]);
      await expect(readSummary()).resolves.toEqual({ runSummaries: [{ runId, purpose: 'test', outcome: 'not_run', at: storage.run().finishedAt }] });
      return;
    }
    const sessionInput = sessionInputBoundary({
      ...(scenario === 'mixed tests' || scenario === 'standalone' ? { check: 'failed' } : {}),
      ...(scenario === 'shared setup' || scenario === 'mixed tests' ? { readiness: 'failed' } : {}),
      ...(scenario === 'cleanup only' || scenario === 'inline cleanup only' ? { cleanup: 'failed' } : {}),
    });
    if (scenario === 'loop') sessionInput.observe.mockResolvedValueOnce({
      ok: true, sessionId, localId: 'check', result: { kind: 'failed', message: 'First iteration failed' },
    });
    const result = await workflowDaemonProcess({ directory, storage, sessionInput, encryption: keyFixture.encryption })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: keyFixture.encryption.witness, acceptedEnvelope,
    });
    const expected = scenario === 'passed' ? { state: 'succeeded' } : scenario === 'cleanup only' || scenario === 'inline cleanup only' ? { state: 'succeeded', completedWithFailures: true }
      : scenario === 'empty selection' || scenario === 'standalone empty' ? { state: 'skipped', reason: 'no_matching_tests' }
      : { state: 'failed', reason: scenario === 'shared setup' ? 'workflow_not_set_up' : 'workflow_tests_failed' };
    const { settledTerminalCustody, ...durableOutcome } = result;
    expect(settledTerminalCustody).toBe(true);
    expect(durableOutcome).toMatchObject(expected);
    const reopened = await storage.execute({ operation: 'get', runId });
    expect(reopened).toMatchObject({ run: { state: expected.state, ...('reason' in expected ? { errorCode: expected.reason } : {}) } });
    if (!('reason' in expected)) expect(storage.run().errorCode).toBeUndefined();
    const replacement = sessionInputBoundary();
    await expect(workflowDaemonProcess({ directory, storage, sessionInput: replacement, encryption: keyFixture.encryption })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: keyFixture.encryption.witness, acceptedEnvelope,
    })).resolves.toEqual(durableOutcome);
    expect(replacement.enqueue).not.toHaveBeenCalled();
    await expect(storage.execute({ operation: 'get', runId })).resolves.toEqual(reopened);
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage, definitions: { get: vi.fn() },
      resolveEncryption: async () => keyFixture.encryption,
      prepareWorkspace: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.wait', input: { runId, timeoutSeconds: 1 },
      context: { surface: 'rpc', authority: 'account_automation' },
    })).resolves.toMatchObject({ observation: 'terminal', run: storage.run() });
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(
      scenario === 'mixed tests' ? ['check', 'readiness', 'green', 'cleanup']
        : scenario === 'shared setup' ? ['readiness', 'cleanup'] : scenario === 'passed' ? ['green'] : scenario === 'loop' ? ['check', 'check', 'cleanup']
        : scenario === 'empty selection' || scenario === 'standalone empty' ? ['cleanup']
        : scenario === 'standalone' ? ['check'] : ['green', 'cleanup']);
    if (scenario === 'mixed tests' || scenario === 'shared setup') {
      const progressFor = (id: string) => openRowProgress(storage, rowFor(storage, id, runCrypto)!, runCrypto);
      expect(progressFor('readiness').reason).toMatchObject({
        code: 'session_input_failed', message: 'Provider rejected the required step input',
      });
      expect(progressFor('setup').reason?.code).toBe('workflow_not_set_up');
      if (scenario === 'shared setup') expect(rowFor(storage, 'green', runCrypto)).toBeUndefined();
      else expect(progressFor('unready').reason?.code).toBe('workflow_not_set_up');
      const at = storage.run().finishedAt;
      const member = (blockId: keyof typeof childRefs, outcome: string) =>
        ({ blockId, outcome, workflowRef: childRefs[blockId], at,
          ...(outcome === 'not_run' ? {} : { invocationId: rowFor(storage, blockId, runCrypto)!.id }),
          ...(outcome === 'failed' ? { errorCode: 'workflow_tests_failed', failedStepTitle: checkTitle, failedStepInvocationId: rowFor(storage, 'check', runCrypto)!.id } : {}),
          ...(outcome === 'not_set_up' ? { errorCode: 'workflow_not_set_up', failedStepTitle: setupTitle, failedStepInvocationId: rowFor(storage, 'readiness', runCrypto)!.id } : {}),
        });
      const reads = vi.fn(async (...args: Parameters<typeof storage.execute>) => await storage.execute(...args));
      const home = 'http://workflow-home.test';
      const transport = mode === 'e2ee' ? vi.spyOn(axios, 'post').mockClear().mockImplementation(async (url, body: unknown) => {
        expect(url).toBe(home + WORKFLOW_RUN_STORAGE_HTTP_PATH);
        expect(body).toEqual({ operation: 'summaries', request: { runIds: [runId] }, pageByteLimit: expect.any(Number) });
        if (typeof body !== 'object' || body === null || !('request' in body)
          || !('pageByteLimit' in body) || typeof body.pageByteLimit !== 'number') throw new Error('Invalid storage request');
        const data = await reads({ operation: 'summaries', request: WorkflowRunSummariesRequestV1Schema.parse(body.request),
          pageByteLimit: body.pageByteLimit });
        expect(data).toMatchObject({ acceptedEnvelopesByRunId: { [runId]: acceptedEnvelope } });
        for (const title of [checkTitle, setupTitle]) {
          expect(JSON.stringify(body)).not.toContain(title);
          expect(JSON.stringify(data)).not.toContain(title);
        }
        return { data };
      }) : undefined;
      const logPath = join(directory, 'summary.log');
      let restoreLogger: (() => void) | undefined;
      if (transport) {
        const oldLogLevel = process.env.HAPPIER_LOG_LEVEL;
        process.env.HAPPIER_LOG_LEVEL = 'debug';
        const capturedLogger = new Logger({ logFilePath: logPath, allowDangerousRemoteLogging: false, pruneCurrentProcessLogs: false });
        if (oldLogLevel === undefined) delete process.env.HAPPIER_LOG_LEVEL;
        else process.env.HAPPIER_LOG_LEVEL = oldLogLevel;
        restoreLogger = bindProcessLogger(capturedLogger);
        capturedLogger.debug('Reading encrypted Run summaries');
      }
      try {
        await expect(readSummary(transport ? createWorkflowRunStorageClient({ token: 'test-token', serverHttpBaseUrl: home })
          : { execute: reads })).resolves.toEqual({ runSummaries: [{ runId, purpose: 'suite', at: storage.run().finishedAt,
          outcome: scenario === 'mixed tests' ? 'failed' : 'not_set_up',
          errorCode: expected.reason, failedStepTitle: scenario === 'mixed tests' ? checkTitle : setupTitle,
          failedStepInvocationId: rowFor(storage, scenario === 'mixed tests' ? 'check' : 'readiness', runCrypto)!.id,
          memberResults: scenario === 'mixed tests'
            ? [member('red', 'failed'), member('unready', 'not_set_up'), member('green', 'passed')]
            : [member('green', 'not_run')],
        }] });
      } finally {
        restoreLogger?.();
      }
      if (transport) {
        expect(transport).toHaveBeenCalledTimes(1);
        const log = await readFile(logPath, 'utf8');
        expect(log).toContain('Reading encrypted Run summaries');
        expect(log).not.toContain(checkTitle);
        expect(log).not.toContain(setupTitle);
      }
      expect(reads.mock.calls.map(([operation]) => operation.operation)).toEqual(['summaries']);
    }
    if (scenario === 'passed') {
      await expect(readSummary()).resolves.toEqual({ runSummaries: [{ runId, purpose: 'test', outcome: 'passed', at: storage.run().finishedAt }] });
    }
    if (scenario === 'standalone') {
      await expect(readSummary()).resolves.toEqual({ runSummaries: [{
        runId, purpose: 'test', outcome: 'failed', errorCode: 'workflow_tests_failed', failedStepTitle: checkTitle, at: storage.run().finishedAt,
        failedStepInvocationId: rowFor(storage, 'check')!.id,
      }] });
    }
    if (scenario === 'loop') {
      const rows = storage.rows().filter(({ index }) => openRowProgress(storage, index).invocationPath.blockId === 'red');
      expect(rows.map(({ index }) => index.lifecycle)).toEqual(['failed', 'completed']);
      await expect(owner.execute({ actionId: 'workflow.run.summaries', input: { runIds: [runId] },
        context: { surface: 'rpc', authority: 'account_automation' },
      })).resolves.toMatchObject({ runSummaries: [{ memberResults: [
        { blockId: 'red', row: [{ blockId: 'loop', index: 0 }], outcome: 'failed',
          errorCode: 'workflow_tests_failed', failedStepTitle: checkTitle },
        { blockId: 'red', row: [{ blockId: 'loop', index: 1 }], outcome: 'passed' },
      ] }] });
    }
  },
);

it.each([
  ['root', 'failed', false],
  ['group', 'failed', false],
  ['group', 'failed', true],
  ['nested', 'failed', false],
  ['item', 'failed', false],
  ['group', 'recovered', false],
  ['group', 'cleanup_failed', false],
  ['group', 'condition_false', false],
  ['group', 'no_work', false],
  ['group', 'cancelled', false],
] as const)('replays an edited cleanup with the original body outcome (%s, %s, restart: %s)', async (scope, outcome, restart) => {
  const directory = await projectDirectory();
  const sourceArtifactId = 'def-1';
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const context = { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'safe-yolo' as const,
    externalActionTarget: { kind: 'machine' as const, machineId, project: { machineId, directory } } };
  const stopped = outcome === 'no_work' || outcome === 'cancelled';
  const finishSummary = 'No files needed review in this revision.';

  const makeDefinition = (prompt: string): WorkflowDefinitionV1 => {
    const body: WorkflowDefinitionV1['blocks'] = outcome === 'no_work'
      ? [step('inspect'), { kind: 'finish', id: 'work', outcome: 'no_work',
        summary: { kind: 'result', producer: { blockId: 'inspect', scope: { kind: 'current' } }, path: [] } }, step('after')]
      : [...(scope === 'root' ? [step('successful-neighbour')] : []), step('work', outcome === 'recovered' ? { onFailure: { then: 'continue', steps: [step('explain')] } }
        : outcome === 'condition_false' ? { onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: 1 },
          right: { kind: 'literal', value: 2 } } } : {}),
        ...(outcome === 'cancelled' ? [step('after')] : [])];
    const always = [step('cleanup', { document: { text: prompt, references: [], attachments: [] } })];
    const group: WorkflowDefinitionV1['blocks'][number] = { kind: 'group', id: 'group', body, always };
    const blocks: WorkflowDefinitionV1['blocks'] = scope === 'root' ? body
      : [scope === 'nested' ? { kind: 'group', id: 'outer', body: [group, step('later')], always: [step('outer-cleanup')] }
        : scope === 'item' ? { kind: 'loop', id: 'items', body: [group],
          repetition: { kind: 'items', items: { kind: 'literal', value: ['only'] }, execution: 'sequential', failurePolicy: 'collect_outcomes' } }
        : group, step('publish')];
    return { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks,
      ...(scope === 'root' ? { alwaysAtEnd: always } : stopped ? { alwaysAtEnd: [step('root-cleanup')] } : {}) };
  };
  const definition = makeDefinition('cleanup');
  // Collecting item outcomes lets the Run go on after the failed item, as in the source Run.
  const publishes = (!stopped && outcome !== 'failed') || scope === 'item';
  const following = [...(scope === 'nested' ? ['outer-cleanup'] : []), ...(publishes ? ['publish'] : []),
    ...(stopped ? ['root-cleanup'] : [])];
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow with cleanup' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const start = async (definition: WorkflowDefinitionV1, prior?: WorkflowRunStorageTestkit) => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    stores.set(runId, storage);
    await owner.execute({
      actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', sourceArtifactId, definition,
        ...(prior ? { replay: { intent: 'from_occurrence', runId: prior.run().id, sourceAttemptId: rowFor(prior, 'cleanup')!.id,
          fromOccurrencePath: { blockId: 'cleanup',
            scope: scope === 'item' ? [{ kind: 'iteration', blockId: 'items', index: 0 }] : [] } } } : {}) } }),
      context,
    });
    return storage;
  };
  const run = (storage: WorkflowRunStorageTestkit, sessionInput: ReturnType<typeof sessionInputBoundary>, signal?: AbortSignal) => {
    const { id, revision } = storage.run();
    return workflowDaemonProcess({ storage, sessionInput, directory })({
      runId: id, attempt: 0, expectedRevision: revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
      ...(signal ? { signal, storageSignal: signal } : {}),
    });
  };
  const original = await start(definition);
  const originalInput = sessionInputBoundary(outcome === 'cancelled'
    ? { work: { kind: 'cancelled', message: 'Provider stopped the turn' }, cleanup: 'failed' }
    : outcome === 'no_work' ? { inspect: { kind: 'final_text', text: finishSummary }, cleanup: 'failed' }
    : outcome === 'cleanup_failed' || outcome === 'condition_false' ? { cleanup: 'failed' } : { work: 'failed' });
  const originalResult = await run(original, originalInput);
  const failure = { state: 'failed', reason: 'session_input_failed' };
  const bodyStop = outcome === 'no_work' ? { state: 'skipped', reason: 'no_work' }
    : { state: 'cancelled', reason: 'session_input_cancelled' };
  expect(originalResult).toMatchObject(stopped ? bodyStop : outcome === 'recovered' || scope === 'item'
    ? { state: 'succeeded' } : failure);
  expect(rowFor(original, 'work')?.lifecycle).toBe(outcome === 'no_work' || outcome === 'cleanup_failed' ? 'completed'
    : outcome === 'cancelled' ? 'cancelled' : outcome === 'condition_false' ? 'skipped' : 'failed');
  const reopen = (storage: WorkflowRunStorageTestkit) =>
    owner.execute({ actionId: 'workflow.run.get', input: { runId: storage.run().id }, context });
  if (outcome === 'no_work') {
    await expect(reopen(original)).resolves.toMatchObject({ run: { state: 'skipped', skippedSummary: finishSummary } });
    const replacement = sessionInputBoundary();
    const { settledTerminalCustody, ...durableOutcome } = originalResult;
    expect(settledTerminalCustody).toBe(true);
    await expect(run(original, replacement)).resolves.toEqual(durableOutcome);
    expect(replacement.enqueue).not.toHaveBeenCalled();
  }
  if (stopped) {
    // The failed cleanup is selectable in Debug, even when the body stopped quietly.
    expect(rowFor(original, 'cleanup')?.lifecycle).toBe('failed');
    expect(originalInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual([outcome === 'cancelled' ? 'work' : 'inspect', 'cleanup', 'root-cleanup']);
  }

  let prior = original;
  for (const prompt of outcome === 'failed' || outcome === 'no_work' ? ['revised cleanup', 'final cleanup'] : ['revised cleanup']) {
    const replay = await start(makeDefinition(prompt), prior);
    const interruption = new AbortController();
    const cleanupFails = outcome === 'no_work' && prior === original;
    const sessionInput = sessionInputBoundary(cleanupFails ? { [prompt]: 'failed' } : {}, { onObserve: async label => {
      if (restart && prior === original && label === prompt && !interruption.signal.aborted) {
        interruption.abort(new Error('daemon_restart'));
        interruption.signal.throwIfAborted();
      }
    } });
    if (restart && prior === original) {
      await expect(run(replay, sessionInput, interruption.signal)).rejects.toThrow();
      expect(interruption.signal.aborted).toBe(true);
      expect(rowFor(replay, 'cleanup')?.lifecycle).toBe('running');
      expect(rowFor(replay, 'publish')).toBeUndefined();
    }
    const result = await run(replay, sessionInput);
    const sent = sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text));
    expect(sent).toEqual([prompt, ...following]);
    expect(result).toMatchObject(stopped ? bodyStop : publishes ? { state: 'succeeded' } : failure);
    expect(replay.run().state).toBe(stopped ? bodyStop.state : publishes ? 'succeeded' : 'failed');
    if (stopped) {
      expect.soft(await reopen(replay)).toMatchObject({ run: { state: bodyStop.state,
        ...(outcome === 'no_work' ? { skippedSummary: finishSummary } : {}) } });
    }
    expect(rowFor(replay, 'work')).toBeUndefined();
    expect(rowFor(replay, 'cleanup')?.lifecycle).toBe(cleanupFails ? 'failed' : 'completed');
    if (scope === 'root') {
      await expect(reopen(replay)).resolves.toMatchObject({
        run: { state: 'failed' },
        replay: {
          reused: [{ blockId: 'successful-neighbour', scope: [] }],
          reusedFailures: [{ blockId: 'work', scope: [] }],
        },
      });
    }
    prior = replay;
  }
});

it.each(['A', 'B'] as const)('opens the actual Run %s producer after two edited occurrence replays', async (producerRun) => {
  const directory = await projectDirectory();
  const sourceArtifactId = 'def-1';
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const resultReference = { kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] } as const;
  const makeDefinition = (first: string, second: string, handler = 'explain'): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [
      step('first', { document: { text: first, references: [], attachments: [] } }),
      step('second', { document: { text: second, references: [], attachments: [] }, input: [{ ...resultReference }],
        onFailure: { then: 'stop', steps: [step('explain', { document: { text: handler, references: [], attachments: [] } })] } }),
    ],
    finalOutput: { ...resultReference },
  });
  const definition = makeDefinition('first', 'second');
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow for repeated replay' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
    definitions: unexpectedWorkflowDefinitions(), runs: owner });
  const run = async (definition: WorkflowDefinitionV1, sessionInput: ReturnType<typeof sessionInputBoundary>,
    prior?: WorkflowRunStorageTestkit, cut?: string) => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    stores.set(runId, storage);
    const attempt = prior && cut ? rowFor(prior, cut)! : undefined;
    if (attempt) expect(attempt.lifecycle).toBe(cut === 'first' ? 'completed' : 'failed');
    const admitted = await actions({
      actionId: 'workflow.run.start',
      input: { runId, source: { kind: 'inline', sourceArtifactId, definition,
        ...(prior && attempt ? { replay: { intent: 'from_occurrence', runId: prior.run().id, sourceAttemptId: attempt.id,
          fromOccurrencePath: openRowProgress(prior, attempt).invocationPath } } : {}) } },
      context,
    });
    expect(admitted).toMatchObject({ admission: 'created' });
    const result = await workflowDaemonProcess({ storage, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
    });
    return { storage, result, prompts: sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)) };
  };

  const a = await run(definition, sessionInputBoundary({ second: 'failed', explain: 'failed' }));
  expect(a.result.state).toBe('failed');
  expect(a.prompts).toEqual(['first', 'second', 'explain']);
  expect(rowFor(a.storage, 'second')?.lifecycle).toBe('failed');
  expect(rowFor(a.storage, 'explain')?.lifecycle).toBe('failed');
  if (producerRun === 'A') {
    const handler = await run(makeDefinition('first', 'second', 'edited handler'), sessionInputBoundary(), a.storage, 'explain');
    expect(handler.result).toMatchObject({ state: 'failed', reason: 'workflow_seed_cut_invalid' });
    expect(handler.prompts).toEqual([]);
  }
  const b = await run(makeDefinition(producerRun === 'A' ? 'first' : 'edited first', 'edited second'),
    sessionInputBoundary({ 'edited second': 'failed' }), a.storage, producerRun === 'A' ? 'second' : 'first');
  expect(b.result.state).toBe('failed');
  expect(b.prompts).toEqual(producerRun === 'A' ? ['edited second', 'explain'] : ['edited first', 'edited second', 'explain']);
  const inputs = sessionInputBoundary();
  const c = await run(makeDefinition(producerRun === 'A' ? 'first' : 'edited first', 'final second'), inputs, b.storage, 'second');
  expect(c.result.state).toBe('succeeded');
  expect(c.prompts).toEqual(['final second']);
  const answer = producerRun === 'A' ? 'first' : 'edited first';
  expect(inputs.enqueue.mock.calls[0]?.[0].text).toContain(answer);
  const result = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(
    await actions({ actionId: 'workflow.run.get', input: { runId: c.storage.run().id }, context }));
  expect(result).toMatchObject({ result: answer, replay: { sourceRunId: b.storage.run().id } });
  const source = result.finalOutputSource!;
  const opened = await actions({ actionId: 'workflow.run.invocations.get',
    input: { runId: source.runId, invocationId: source.recordId }, context });
  const producer = producerRun === 'A' ? a.storage : b.storage;
  expect(opened).toMatchObject({ invocation: {
    index: { runId: producer.run().id, id: rowFor(producer, 'first')!.id }, progress: { result: answer },
  } });
});

it('runs commands added to Starting state around the saved suite test', async () => {
  const { addSuiteCommand, readSuiteStartingState } = await import(
    '../../../../../apps/ui/sources/sync/domains/workflows/workflowSuiteStartingState');
  const { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } = await import(
    '../../../../../apps/ui/sources/sync/domains/workflows/workflowAuthoring');
  const { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } = await import(
    '@happier-dev/protocol/workflows/workflowDocumentV1');

  const directory = await projectDirectory();
  const runId = randomUUID();
  const definitionId = randomUUID();
  const testId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const draft = buildWorkflowEditorDraftFromDefinition({ draftId: definitionId, name: 'Command suite', definition: {
    version: 1, purpose: 'suite', inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'workflow', id: 'check', workflowRef: testId, input: {}, onFailure: { then: 'continue' } }],
  } });
  const commands = ['printf "before test"', 'printf "after test"'];
  const edited = addSuiteCommand(addSuiteCommand(draft, 'beforeAll', commands[0]!), 'afterAll', commands[1]!);
  const validated = validateWorkflowEditorDraft(edited);
  if (!validated.valid || !validated.normalizedDefinition) throw new Error(JSON.stringify(validated.issues));
  const parsed = await parseWorkflowDocumentYamlIngressV1(await serializeWorkflowDocumentYamlV1({
    kind: 'happier.workflow', version: 1, title: edited.name, definition: validated.normalizedDefinition,
  }));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const definition = parsed.document.definition;
  const reopened = buildWorkflowEditorDraftFromDefinition({ draftId: definitionId, name: edited.name, definition });
  expect(readSuiteStartingState(reopened).moments.map(({ moment }) => moment)).toEqual(['beforeAll', 'afterAll']);

  const child: WorkflowDefinitionV1 = { version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('inside-test')] };
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage,
    definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: edited.name } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
      readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === testId
        ? { sourceKey: testId, definitionId: testId, revision, definition: child } : null,
    } }),
    admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({
      ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
    }) }),
  });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const source = { kind: 'saved', definitionId, revision } as const;
  await owner.execute({
    actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: WorkflowRunStartRequestV1Schema.parse({ runId, source }), context,
  });
  const sessionInput = sessionInputBoundary();
  const machineCommandRun = vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
  const action = { executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), machineCommandRun }),
    buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) => ({
      ...buildWorkflowActionContext(execution), bypassApprovals: true,
    }), observeRun: async () => { throw new Error('Command does not launch a Run'); } };
  await expect(workflowDaemonProcess({ directory, storage, sessionInput, action })({ runId, attempt: 0,
    expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()! }))
    .resolves.toMatchObject({ state: 'succeeded' });
  expect(machineCommandRun.mock.calls).toEqual(commands.map(command => [expect.objectContaining({ command }), expect.anything()]));
  expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['inside-test']);
  const [before, after] = machineCommandRun.mock.invocationCallOrder;
  expect(before).toBeLessThan(sessionInput.enqueue.mock.invocationCallOrder[0]!);
  expect(after).toBeGreaterThan(sessionInput.enqueue.mock.invocationCallOrder[0]!);
});

it.each(['plain', 'e2ee'] as const)('retains the original failed Command reading after two occurrence replays (%s)', async mode => {
  const directory = await projectDirectory();
  const { encryption, admissionCensus } = await createDirectRunKeyFixture(mode);
  const sourceArtifactId = 'def-1';
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [
    { kind: 'action', id: 'measure', actionId: 'machines.command.run', report: { kind: 'reading' },
      input: { command: { kind: 'literal', value: 'exit 7' } },
      onFailure: { then: 'continue', steps: [step('record-failure')] } },
    step('report'),
  ] };
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow with a failed measurement' } }) },
    resolveEncryption: async () => encryption, randomBytes,
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
    definitions: unexpectedWorkflowDefinitions(), runs: owner });
  const report = { reading: { kind: 'unavailable', reason: 'command_failed' },
    revision: 'original-commit', environment: 'source', runner: machineId } as const;
  const machineCommandRun = vi.fn(async () => ({ exitCode: 7, stdout: '', stderr: '', report }));
  const action = { executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), machineCommandRun }),
    buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) => ({
      ...buildWorkflowActionContext(execution), bypassApprovals: true,
    }), observeRun: async () => { throw new Error('Command does not launch a Run'); } };
  const run = async (prompt: string, prior?: Readonly<{ storage: WorkflowRunStorageTestkit; runCrypto: WorkflowRunDataKeyV1 }>) => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, keyCensus: admissionCensus(runId) });
    stores.set(runId, storage);
    const fromOccurrencePath = { blockId: 'report', scope: [] };
    await expect(actions({ actionId: 'workflow.run.start', context, input: { runId,
      source: { kind: 'inline', sourceArtifactId, definition: { ...definition,
        blocks: [definition.blocks[0]!, step('report', { document: { text: prompt, references: [], attachments: [] } })] },
        ...(prior ? { replay: { intent: 'from_occurrence', runId: prior.storage.run().id,
          sourceAttemptId: rowFor(prior.storage, 'report', prior.runCrypto)!.id,
          fromOccurrencePath } } : {}) },
    } })).resolves.toMatchObject({ admission: 'created' });
    const acceptedEnvelope = storage.acceptedEnvelope()!;
    const sessionInput = sessionInputBoundary();
    await expect(workflowDaemonProcess({ directory, storage, sessionInput, action, encryption })({ runId, attempt: 0,
      expectedRevision: storage.run().revision, accountCurrentness: encryption.witness, acceptedEnvelope }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(prior ? [prompt] : ['record-failure', prompt]);
    const resolved = await resolveWorkflowRunDataKeyV1({ encryption, census: WorkflowRunRecipientCensusResponseV1Schema.parse(
      await storage.execute({ operation: 'run-key.census', runId })) });
    if (resolved.kind !== 'available') throw new Error(resolved.reason);
    return { storage, runCrypto: resolved.encryption.runCrypto };
  };
  const original = await run('report');
  const originalInvocation = rowFor(original.storage, 'measure', original.runCrypto)!;
  const { runId, id, attempt } = originalInvocation;
  const reading = { reading: report.reading, source: { revision: report.revision, environment: report.environment, runner: report.runner,
    invocation: { runId, invocationRecordId: id, invocationAttempt: attempt } } };
  await expect(actions({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: id }, context })).resolves.toMatchObject({
    invocation: { index: { lifecycle: 'failed' }, progress: { reason: { code: 'command_failed' }, reading } },
  });

  let prior = original;
  for (const prompt of ['edited report', 'final report']) {
    const replay = await run(prompt, prior);
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...replay.runCrypto,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: replay.storage.run().id },
      envelope: parseWorkflowStoredContentEnvelopeV1(replay.storage.acceptedEnvelope()!),
    });
    if (opened.kind !== 'available' || !('executionSeed' in opened.content) || opened.content.executionSeed?.kind !== 'replay') {
      throw new Error('Replay seed did not open');
    }
    const priorCommand = opened.content.executionSeed.source.facts.find(fact => fact.index.id === id);
    expect.soft(priorCommand, prompt).toMatchObject({ index: { runId, id, lifecycle: 'failed' },
      progress: { reason: { code: 'command_failed' }, reading } });
    expect(priorCommand?.progress.result).toBeUndefined();
    expect(rowFor(replay.storage, 'measure', replay.runCrypto)).toBeUndefined();
    prior = replay;
  }
  expect(machineCommandRun).toHaveBeenCalledOnce();
});

it('preserves the typed reason from a mixed Parallel result across occurrence replays', async () => {
  const directory = await projectDirectory();
  const sourceArtifactId = 'def-1';
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const result = { kind: 'result' as const, producer: { blockId: 'fan', scope: { kind: 'current' as const } }, path: [] };
  const makeDefinition = (prompt: string): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [fanOutDefinition('collect_outcomes').blocks[0]!, {
      kind: 'if', id: 'check-outcomes', when: {
        kind: 'all', conditions: [
          { kind: 'compare', operator: 'eq', left: { ...result, path: [0, 'status'] }, right: { kind: 'literal', value: 'completed' } },
          { kind: 'compare', operator: 'eq', left: { ...result, path: [1, 'reason'] }, right: { kind: 'literal', value: 'session_input_failed' } },
        ],
      },
      then: [step('matched', { document: { text: prompt, references: [], attachments: [] } })],
      otherwise: [step('other-outcome')],
    }],
  });
  const definition = makeDefinition('matched');
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow with branch outcomes' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  let prior: WorkflowRunStorageTestkit | undefined;
  for (const prompt of ['matched', 'matched again', 'matched once more']) {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    stores.set(runId, storage);
    await owner.execute({
      actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', sourceArtifactId, definition: makeDefinition(prompt),
        ...(prior ? { replay: { intent: 'from_occurrence', runId: prior.run().id, sourceAttemptId: rowFor(prior, 'check-outcomes')!.id,
          fromOccurrencePath: { blockId: 'check-outcomes', scope: [] } } } : {}) } }),
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
        externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } },
    });
    const sessionInput = sessionInputBoundary({ bad: 'failed' });
    await expect(workflowDaemonProcess({ storage, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
      acceptedEnvelope: storage.acceptedEnvelope()!,
    })).resolves.toMatchObject({ state: 'succeeded' });
    const sent = sessionInput.enqueue.mock.calls.map(([request]) => request.text);
    expect(sent.map(leafLabel)).toEqual(prior ? [prompt] : expect.arrayContaining(['good', 'bad', prompt]));
    expect(rowFor(storage, 'other-outcome')).toBeUndefined();
    prior = storage;
  }
});

it.each(['Run Role override', 'saved Role'] as const)('checks the %s when replaying an edited Workflow', async (roleSource) => {
  const directory = await projectDirectory();
  const roleId = 'local-reviewer';
  const savedRole = roleSource === 'saved Role';
  const roleOverrides = savedRole ? [] : [{ roleId, secondOpinion: 'encouraged' as const }];
  const role = {
    roleId, name: 'Local reviewer', runsAs: { kind: 'session' as const },
    engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) },
    instructions: roleInstructionsFromTextV1('Check the original assumptions.'),
  };
  let savedInstructions = role.instructions;
  const definition: WorkflowDefinitionV1 = {
    version: 1, inputs: [], defaults: { conversation: retainedConversationDefaults().conversation, roleId },
    ...(savedRole ? {} : { roles: [role] }), blocks: [
      step('first'),
      step('second', { input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }] }),
    ],
  };
  const sourceArtifactId = 'def-1';
  const sourceRunId = randomUUID();
  const source = createWorkflowRunStorageTestkit({ runId: sourceRunId, machineId, origin: { kind: 'direct' } });
  const start = (input: unknown, storage: WorkflowRunStorageTestkit) => createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => (operation.runId === sourceRunId ? source : storage).execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow for Role replay' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({
      ...(savedRole ? { roleSelection: { settingsRoles: { [roleId]: {
        name: role.name, engine: role.engine, runsAs: role.runsAs, instructions: savedInstructions,
        workspaceWrites: 'allow' as const, secondOpinion: 'off' as const, enabled: true,
      } } } } : {}),
      effects: { resolveTargetAvailability: async () => true },
    }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  }).execute({
    actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse(input),
    context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } },
  });
  const execute = async (storage: WorkflowRunStorageTestkit, sessionInput: ReturnType<typeof sessionInputBoundary>) => {
    const { id, revision } = storage.run();
    return workflowDaemonProcess({ storage, sessionInput, directory })({
      runId: id, attempt: 0, expectedRevision: revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
    });
  };
  await start({ runId: sourceRunId, source: { kind: 'inline', sourceArtifactId, definition }, roleOverrides }, source);
  const originalInputs = sessionInputBoundary();
  originalInputs.observe.mockImplementationOnce(async request => {
    await request.onInputMaterialized?.(Date.now());
    return { ok: true, sessionId: request.sessionId, localId: request.localId,
      result: { kind: 'final_text', text: 'answer from the source Run' } };
  });
  await expect(execute(source, originalInputs)).resolves.toMatchObject({ state: 'succeeded' });
  expect(originalInputs.enqueue.mock.calls[0]?.[0].text).toContain('Check the original assumptions.');

  const revised = { ...definition, blocks: [definition.blocks[0]!, step('second', {
    ...(definition.blocks[1] as WorkflowStep),
    document: { text: 'revised second', references: [], attachments: [] },
  })] };
  for (const explicitlyResend of [true, false]) {
    const runId = randomUUID();
    const destination = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const input = {
      runId, source: { kind: 'inline', sourceArtifactId, definition: revised, replay: { intent: 'from_occurrence', runId: sourceRunId,
        sourceAttemptId: rowFor(source, 'second')!.id, fromOccurrencePath: { blockId: 'second', scope: [] } } },
      ...(explicitlyResend ? { roleOverrides } : {}),
    };
    await start(input, destination);
    const replayInputs = sessionInputBoundary();
    await expect(execute(destination, replayInputs)).resolves.toMatchObject({ state: 'succeeded' });
    expect(replayInputs.enqueue.mock.calls).toHaveLength(1);
    expect(replayInputs.enqueue.mock.calls[0]?.[0].text).toContain('revised second');
    expect(replayInputs.enqueue.mock.calls[0]?.[0].text).toContain('answer from the source Run');
    expect(replayInputs.enqueue.mock.calls[0]?.[0].text).toContain('Check the original assumptions.');
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(destination.acceptedEnvelope()!),
    })).toMatchObject({ kind: 'available', content: { roleOverrides,
      materializedLeaves: expect.arrayContaining([expect.objectContaining({ blockId: 'second',
        role: expect.objectContaining({ secondOpinion: savedRole ? 'off' : 'encouraged' }) })]),
    } });
    await expect(start(input, destination)).resolves.toMatchObject({ run: { id: runId } });
  }

  const replayWith = (roleOverrides: unknown, storage: WorkflowRunStorageTestkit, runId: string) => start({
    runId, source: { kind: 'inline', sourceArtifactId, definition: revised, replay: { intent: 'from_occurrence', runId: sourceRunId,
      sourceAttemptId: rowFor(source, 'second')!.id, fromOccurrencePath: { blockId: 'second', scope: [] } } }, roleOverrides,
  }, storage);
  if (savedRole) {
    savedInstructions = roleInstructionsFromTextV1('Check the revised documentation.');
    const repeatId = randomUUID();
    const repeat = createWorkflowRunStorageTestkit({ runId: repeatId, machineId, origin: { kind: 'direct' } });
    await start({ runId: repeatId, source: { kind: 'inline', definition, replay: { runId: sourceRunId } } }, repeat);
    const repeatedInputs = sessionInputBoundary();
    await expect(execute(repeat, repeatedInputs)).resolves.toMatchObject({ state: 'succeeded' });
    expect(repeatedInputs.enqueue.mock.calls[0]?.[0].text).toContain('Check the original assumptions.');

    const editedId = randomUUID();
    const edited = createWorkflowRunStorageTestkit({ runId: editedId, machineId, origin: { kind: 'direct' } });
    await expect(replayWith([], edited, editedId)).rejects.toMatchObject({ code: 'workflow_seed_cut_invalid' });
    expect(edited.acceptedEnvelope()).toBeFalsy();
    return;
  }
  const sameChoiceId = randomUUID();
  const sameChoice = createWorkflowRunStorageTestkit({ runId: sameChoiceId, machineId, origin: { kind: 'direct' } });
  await replayWith([{ roleId, secondOpinion: 'encouraged', workspaceWrites: 'allow' }], sameChoice, sameChoiceId);
  const sameChoiceInputs = sessionInputBoundary();
  await expect(execute(sameChoice, sameChoiceInputs)).resolves.toMatchObject({ state: 'succeeded' });
  expect(sameChoiceInputs.enqueue).toHaveBeenCalledOnce();
  expect(sameChoiceInputs.enqueue.mock.calls[0]?.[0].text).toContain('answer from the source Run');

  const changedId = randomUUID();
  const changed = createWorkflowRunStorageTestkit({ runId: changedId, machineId, origin: { kind: 'direct' } });
  await expect(replayWith([{ roleId, secondOpinion: 'off' }], changed, changedId)).rejects.toMatchObject({ code: 'workflow_seed_cut_invalid' });
  expect(changed.acceptedEnvelope()).toBeFalsy();
});

it('replays an edited Workflow from its failed step after a conditional Role loses its default Agent', async () => {
  const directory = await projectDirectory();
  const roleId = 'local-reviewer';
  const defaultAgentKey = buildBackendTargetKeyV2(agentTarget);
  const laterAgent = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
  const laterAgentKey = buildBackendTargetKeyV2(laterAgent);
  const sourceArtifactId = 'def-1';
  const sourceRunId = randomUUID();
  const runId = randomUUID();
  const source = createWorkflowRunStorageTestkit({ runId: sourceRunId, machineId, origin: { kind: 'direct' } });
  const destination = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const first = step('first', { execution: { roleId } });
  const second = step('second', { execution: { agentTarget: laterAgent },
    input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }] });
  const condition = { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } } as const;
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { conversation: retainedConversationDefaults().conversation },
    blocks: [{ kind: 'if', id: 'check', when: condition, then: [first, second], otherwise: [] }] };
  const settingsRoles = { [roleId]: {
    name: 'Local reviewer', runsAs: { kind: 'session' as const }, instructions: roleInstructionsFromTextV1('Check the assumptions.'),
    workspaceWrites: 'allow' as const, secondOpinion: 'off' as const, enabled: true,
  } };
  let availableAgentTargetKeys = [defaultAgentKey, laterAgentKey];
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => (operation.runId === sourceRunId ? source : destination).execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow for conditional Role replay' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({
      roleSelection: { settingsRoles, defaultEngine: { agentTargetKey: defaultAgentKey }, availableAgentTargetKeys },
      effects: { resolveTargetAvailability: async ({ selection }) =>
        !selection.agentTarget || availableAgentTargetKeys.includes(buildBackendTargetKeyV2(selection.agentTarget)) },
    }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const start = (input: unknown) => owner.execute({
    actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse(input),
    context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } },
  });
  const execute = (storage: WorkflowRunStorageTestkit, sessionInput: ReturnType<typeof sessionInputBoundary>) => {
    const { id, revision } = storage.run();
    return workflowDaemonProcess({ storage, sessionInput, directory })({
      runId: id, attempt: 0, expectedRevision: revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
    });
  };
  await start({ runId: sourceRunId, source: { kind: 'inline', sourceArtifactId, definition } });
  const originalInputs = sessionInputBoundary({ second: 'failed' });
  originalInputs.observe.mockImplementationOnce(async request => {
    await request.onInputMaterialized?.(Date.now());
    return { ok: true, sessionId: request.sessionId, localId: request.localId,
      result: { kind: 'final_text', text: 'answer from the source Run' } };
  });
  await expect(execute(source, originalInputs)).resolves.toMatchObject({ state: 'interrupted', reason: 'session_input_failed' });
  expect(originalInputs.enqueue.mock.calls).toHaveLength(2);
  expect(originalInputs.enqueue.mock.calls[0]?.[0].text).toContain('Check the assumptions.');
  expect(originalInputs.enqueue.mock.calls[1]?.[0].text).toContain('answer from the source Run');
  expect(rowFor(source, 'first')?.lifecycle).toBe('completed');
  const failed = rowFor(source, 'second')!;
  expect(failed.lifecycle).toBe('failed');

  availableAgentTargetKeys = [laterAgentKey];
  const revised = { ...definition, blocks: [{ kind: 'if', id: 'check', when: condition, then: [first, step('second', {
    ...second, document: { text: 'revised second', references: [], attachments: [] },
  })], otherwise: [] }] };
  await expect(start({ runId, source: { kind: 'inline', sourceArtifactId, definition: revised,
    replay: { intent: 'from_occurrence', runId: sourceRunId, sourceAttemptId: failed.id,
      fromOccurrencePath: { blockId: 'second', scope: [] } } } })).resolves.toMatchObject({ run: { id: runId } });
  const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(destination.acceptedEnvelope()!),
  });
  expect(accepted.kind).toBe('available');
  if (accepted.kind !== 'available') throw new Error(accepted.kind);
  const unavailable = accepted.content.materializedLeaves.find(leaf => leaf.blockId === 'first');
  expect(unavailable).toMatchObject({ unavailableEngine: { code: 'target_unavailable', reason: 'engine_unavailable', roleId } });
  expect(unavailable?.role).toBeUndefined();
  const replayInputs = sessionInputBoundary();
  await expect(execute(destination, replayInputs)).resolves.toMatchObject({ state: 'succeeded' });
  expect(replayInputs.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['revised second']);
  expect(replayInputs.enqueue.mock.calls[0]?.[0].text).toContain('answer from the source Run');
});

it('replays a parallel item with only the finished sibling carried forward', async () => {
  const directory = await projectDirectory();
  const sourceRunId = randomUUID();
  const runId = randomUUID();
  const sourceArtifactId = 'def-1';
  const source = createWorkflowRunStorageTestkit({ runId: sourceRunId, machineId, origin: { kind: 'direct' } });
  const destination = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const definition: WorkflowDefinitionV1 = {
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'loop', id: 'batch', repetition: {
      kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
      items: { kind: 'literal', value: ['first-item', 'middle-item', 'last-item'] },
    }, body: [step('process', { input: [{ kind: 'item', field: 'value' }] })] }],
  };
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => (operation.runId === sourceRunId ? source : destination).execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Batch processing' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const start = (input: unknown) => owner.execute({
    actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse(input), context,
  });
  const execute = async (storage: WorkflowRunStorageTestkit, sessionInput: ReturnType<typeof sessionInputBoundary>) => {
    const { id, revision } = storage.run();
    return workflowDaemonProcess({ storage, sessionInput, directory })({
      runId: id, attempt: 0, expectedRevision: revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
    });
  };
  const identifyItems = (boundary: ReturnType<typeof sessionInputBoundary>) => {
    boundary.enqueue.mockImplementation(async ({ text }) => {
      const item = ['first-item', 'middle-item', 'last-item'].find(value => text.includes(value));
      if (!item) throw new Error('Missing item in Session input');
      return { status: 'accepted', localId: item };
    });
  };
  const path = (blockId: string, index: number) => ({
    blockId, scope: [{ kind: 'iteration' as const, blockId: 'batch', index }],
  });
  const frames = (storage: WorkflowRunStorageTestkit) => storage.rows().flatMap(({ index }) => {
    const progress = openRowProgress(storage, index);
    return progress.frame?.source.kind === 'item' ? [[progress.frame.source.index, index.lifecycle]] : [];
  }).sort();

  await start({ runId: sourceRunId, source: { kind: 'inline', sourceArtifactId, definition } });
  const sourceInputs = sessionInputBoundary({
    'first-item': 'failed', 'middle-item': 'failed',
    'last-item': { kind: 'final_text', text: 'result from the source Run' },
  });
  identifyItems(sourceInputs);
  await expect(execute(source, sourceInputs)).resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true });
  expect(frames(source)).toEqual([['0', 'failed'], ['1', 'failed'], ['2', 'completed']]);
  const fromOccurrencePath = path('process', 1);
  const cut = source.rows().find(({ index }) => {
    const { invocationPath } = openRowProgress(source, index);
    return invocationPath.blockId === 'process' && invocationPath.scope[0]?.kind === 'iteration' && invocationPath.scope[0].index === 1;
  });
  expect(cut).toBeDefined();

  const revised: WorkflowDefinitionV1 = { ...definition,
    finalOutput: { kind: 'result', producer: { blockId: 'batch', scope: { kind: 'current' } }, path: [] },
  };
  await start({
    runId, source: { kind: 'inline', sourceArtifactId, definition: revised,
      replay: { intent: 'from_occurrence', runId: sourceRunId, sourceAttemptId: cut!.index.id, fromOccurrencePath } },
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
    definitions: unexpectedWorkflowDefinitions(), runs: owner });
  const getReplay = () => actions({ actionId: 'workflow.run.get', input: { runId }, context });
  const expectedReplay = { sourceRunId, reused: [path('batch', 2), path('process', 2)] };
  expect.soft(await getReplay()).toMatchObject({ replay: expectedReplay });

  const destinationInputs = sessionInputBoundary();
  identifyItems(destinationInputs);
  await expect(execute(destination, destinationInputs)).resolves.toMatchObject({ state: 'succeeded' });
  expect.soft(destinationInputs.observe.mock.calls.map(([request]) => request.localId).sort()).toEqual(['first-item', 'middle-item']);
  expect.soft(frames(destination)).toEqual([['0', 'completed'], ['1', 'completed']]);
  expect(await getReplay()).toMatchObject({
    replay: expectedReplay,
    result: [
      { index: 0, status: 'completed', results: { process: 'first-item' } },
      { index: 1, status: 'completed', results: { process: 'middle-item' } },
      { index: 2, status: 'completed', results: { process: 'result from the source Run' } },
    ],
  });
});

it.each([
  { scenario: 'continue after restart', mode: 'plain', maxTries: 4 },
  { scenario: 'continue with an earlier review reason', mode: 'plain', maxTries: 4 },
  { scenario: 'continue after answer approval', mode: 'plain', maxTries: 4 },
  { scenario: 'continue after pause and resume', mode: 'plain', maxTries: 4 },
  { scenario: 'continue after transport loss', mode: 'e2ee', maxTries: 4 },
  { scenario: 'continue with stale revision', mode: 'plain', maxTries: 4 },
  { scenario: 'continue with consent required', mode: 'plain', maxTries: 4 },
  { scenario: 'continue without editor attribution', mode: 'plain', maxTries: 4 },
  { scenario: 'continue without an update', mode: 'plain', maxTries: 4 },
  { scenario: 'changes the target', mode: 'plain', maxTries: 4 },
  { scenario: 'raises tries', mode: 'e2ee', maxTries: 3 },
  { scenario: 'lowers tries', mode: 'plain', maxTries: 4 },
  { scenario: 'lowers time', mode: 'plain', maxTries: 4 },
] as const)('edits the running catalog experiment for the next try: $scenario', async ({ scenario, mode, maxTries }) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  runGit(directory, ['init', '--initial-branch=main']);
  const commit = (workspace: string, title: string) => runGit(workspace, [
    '-c', 'user.name=Workflow Test', '-c', 'user.email=workflow@example.test', 'commit', '--allow-empty', '-m', title,
  ]);
  commit(directory, 'Initial version');
  const git = createGitWorkflowWorkspaceTestDependencies();

  const { encryption, admissionCensus, material, accountSecret } = await createDirectRunKeyFixture(mode);
  const credentials: StoredCredentials = { token: 'token',
    encryption: mode === 'e2ee' ? { type: 'legacy', secret: accountSecret } : null };
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' },
    keyCensus: admissionCensus(runId), now: new Date().toISOString() });
  const changesTarget = scenario === 'changes the target';
  const limitsOnly = !changesTarget && !scenario.startsWith('continue ');
  const refusal = scenario === 'continue with consent required' ? 'needs_new_start'
    : scenario === 'continue with stale revision' ? 'stale_revision'
      : scenario === 'continue without editor attribution' ? 'run_access_denied' : undefined;
  const includesUpdate = scenario !== 'continue without an update';
  let competingEdit: WorkflowRunRevisionAdmittedSubmissionV1 | undefined;
  let competingWrite: Promise<WorkflowRunUpdateResultV1> | undefined;
  let disconnectOnce = false;
  let loseRevisionReply = false;
  let loseRecoveryRead = false;
  let loseAnswerReply = false;
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const editorStorage = { ...storage, execute: async (operation: Parameters<typeof storage.execute>[0]) => {
    if (operation.operation !== 'run-revisions.submit') {
      const result = await storage.execute(operation.operation === 'invocations.complete_review'
        && scenario === 'continue without editor attribution' ? { ...operation, updateRequestId: undefined } : operation);
      if (operation.operation === 'invocations.complete_review' && loseAnswerReply) {
        loseAnswerReply = false;
        throw new AxiosError('Lost response', 'ECONNRESET');
      }
      return result;
    }
    const submission = WorkflowRunRevisionSubmissionV1Schema.parse({ runId: operation.runId,
      requestId: operation.requestId, revisionRecord: operation.revisionRecord });
    const admitted = { ...submission, editorAccountId: accountId, editedAtMs: 42 };
    if (operation.requestId === 'competing-edit') {
      competingEdit = admitted;
      return { kind: 'accepted', revision: admitted.revisionRecord.revision };
    }
    if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
    return await submitRevision(admitted);
  } };
  const definitions = unexpectedWorkflowDefinitions();
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage: editorStorage, definitions,
    resolveEncryption: async () => encryption, randomBytes,
    resolveMaterializationContext: async () => ({
      roleSelection: { defaultEngine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) },
        availableAgentTargetKeys: [buildBackendTargetKeyV2(agentTarget)] },
      effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      },
    }),
    admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({
      ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory },
        originalCommittedRevision: runGit(directory, ['rev-parse', 'HEAD']) },
    }) }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true, definitions, runs: owner });
  const target = { kind: 'machine', machineId, project: { machineId, directory } } as const;
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
    runtimeAccountId: accountId, serverId: 'server-1', externalActionTarget: target } as const;
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: runId,
    binding: { serverIdentityId: 'server-1', accountId, custodianAccountId: accountId,
      authentication: { kind: 'account', tokenEpoch: 0 }, machineId, installationId: 'installation',
      requestId: runId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: mode,
      target, admittedMachineRole: 'manage', actionId: WORKFLOW_RUN_START_ACTION_ID_V1 } });
  const startContext = { ...context, actionCaller: { kind: 'host' }, serverIdentityId: 'server-1',
    actionRequestId: runId, externalActionContinuation: true,
    externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
      accountId, serverId: 'server-1', accountEncryptionMode: mode,
      projectAccountRowCipher: createProjectAccountRowCipherV1({ mode, material: material?.material ?? null,
        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: 1 }), randomBytes }),
      isCurrent: async () => true, readArtifact: async () => null,
    } },
  } as const;
  const objective = changesTarget ? 'Get the price page under 50 ms' : 'Reduce price page latency';
  const condition = { kind: 'measure', id: 'speed', name: changesTarget ? 'p95 under 50 ms' : 'Price page latency',
    measure: 'p95', unit: changesTarget ? 'ms' : 's', subject: 'price',
    comparator: 'lt', target: changesTarget ? '50' : '2', precision: 2, mustStay: false, proof: 'self' } as const;
  await expect(owner.execute({ actionId: 'workflow.run.start', context: startContext, input: { runId,
    source: { kind: 'catalog', workflow: 'builtin:improve-through-experiments' },
    inputs: { objective, conditions: [condition], ...(changesTarget ? { goodEnough: condition } : {}), measurement: './measure',
      mode: 'keep_trying', boldness: 'careful', afterRound: limitsOnly || changesTarget ? 'continue' : 'ask_me', maxTries, maxElapsedMs: 60_000 },
  } })).resolves.toMatchObject({ admission: 'created', run: { id: runId } });

  const gates = [2, 3].map(() => ({ entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }));
  const openedKey = await resolveWorkflowRunDataKeyV1({ encryption, census: WorkflowRunRecipientCensusResponseV1Schema.parse(
    await storage.execute({ operation: 'run-key.census', runId })) });
  if (openedKey.kind !== 'available') throw new Error(openedKey.reason);
  const runCrypto = openedKey.encryption.runCrypto;
  const samples = changesTarget ? [900, 800, 400, 220, 210] : limitsOnly ? [9, 10, 10, 6, 5, 4, 4] : [9, 10, 10, 6, 6, 6, 6];
  const commandRules: unknown[] = [];
  const machineCommandRun: NonNullable<Parameters<typeof createActionExecutor>[0]['machineCommandRun']> = async (command, target) => {
    const workspace = target.externalActionTarget?.kind === 'machine' && target.externalActionTarget.project?.directory;
    if (!workspace) throw new Error('Measurement has no workspace');
    const sample = commandRules.length;
    const value = samples[sample];
    if (value === undefined) throw new Error('Unexpected measurement');
    commandRules.push(command.stdin);
    const gate = gates[sample - 2];
    if (gate) {
      gate.entered.resolve();
      await gate.release.promise;
    }
    return { exitCode: 0, stdout: '', stderr: '', report: {
      reading: { kind: 'value', measure: condition.measure, unit: condition.unit, subject: condition.subject, value,
        coverage: 'complete', period: { from: 100, to: 200 } },
      revision: runGit(workspace, ['rev-parse', 'HEAD']), environment: 'bench', runner: 'runner',
    } };
  };
  const action: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['action']> = {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), machineCommandRun }),
    buildContext: async execution => ({
      ...buildWorkflowActionContext(execution), serverId: 'server-1', serverIdentityId: 'server-1', runtimeAccountId: accountId,
      bypassApprovals: true,
      externalActionTarget: { kind: 'machine' as const, machineId: execution.workspace.machineId,
        project: { machineId: execution.workspace.machineId, directory: execution.workspace.directory } },
    }), observeRun: async () => { throw new Error('Command does not launch a Run'); } };
  const prompts: string[] = [];
  let builderNumber = 0;
  const sessionStartup: WorkflowSessionStartup = async ({ request }) => {
    if (!request.directory || !request.sessionCreationCorrespondence) throw new Error('Builder has no workspace or birth');
    commit(request.directory, 'Candidate version');
    const builderSessionId = `experiment-builder-${++builderNumber}`;
    const metadata = { machineId, path: request.directory, sessionCreationCorrespondenceV1: request.sessionCreationCorrespondence };
    freshSessionRecords.set(builderSessionId, createSessionRecordFixture({ id: builderSessionId, active: true,
      machineId, encryptionMode: mode,
      metadata: mode === 'e2ee' ? encodeBase64(encryptLegacy(metadata, accountSecret)) : JSON.stringify(metadata) }));
    freshSessionCreationTags.set(request.sessionCreationCorrespondence.sessionCreationTag, builderSessionId);
    return { sessionId: builderSessionId };
  };
  vi.mocked(axios.get).mockImplementation(async url => {
    const [, builderSessionId] = /^\/v1\/sessions\/([^/]+)\/turns$/.exec(new URL(String(url)).pathname) ?? [];
    // The Session input stand-in returns the builder result without committing transcript turns.
    if (builderSessionId && freshSessionRecords.has(builderSessionId)) return { status: 200,
      data: buildSessionTurnsProjectionV1({ sessionId: builderSessionId, updatedAt: 1, turns: [] }) };
    return await readSessionReadiness(String(url));
  });
  const sessionInput = sessionInputBoundary({ builder: { kind: 'final_text',
    text: JSON.stringify({ idea: 'Candidate idea', change: 'Changed the implementation', lesson: 'Measure it' }) } });
  sessionInput.enqueue.mockImplementation(async ({ text }) => {
    prompts.push(text);
    return { status: 'accepted', localId: 'builder' };
  });
  const observeBuilder = sessionInput.observe.getMockImplementation()!;
  sessionInput.observe.mockImplementation(async request => {
    const reply = await observeBuilder(request);
    return reply.ok ? { ...reply, sessionId: request.sessionId } : reply;
  });
  const workerStorage = { ...storage, execute: async (operation: Parameters<typeof storage.execute>[0]) => {
    if (operation.operation === 'invocations.fact' && operation.lifecycle === 'waiting_for_review'
      && scenario === 'continue with an earlier review reason') {
      const row = storage.rowById(String(operation.invocationId));
      if (!row) throw new Error('Review invocation missing');
      const { id, sequence, parentRecordId, memberOrdinal, attempt } = row.index;
      const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId,
        recordId: id, sequence, parentRecordId, memberOrdinal, attempt };
      const opened = openWorkflowProgressSnapshotV1({ ...runCrypto, binding,
        envelope: parseWorkflowStoredContentEnvelopeV1(operation.contentEnvelope) });
      if (opened.kind !== 'available') throw new Error(opened.kind);
      if (opened.content.invocationPath.blockId === 'ask-me') {
        return await storage.execute({ ...operation, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
          sealWorkflowProgressStoredEnvelopeV1({ ...runCrypto, binding,
            progress: { ...opened.content, reason: { code: 'invalid_result_contract' } } }),
        ) });
      }
    }
    if (operation.operation === 'invocations.current' && competingWrite) await competingWrite;
    if (operation.operation === 'transition' && operation.revisionRecord && loseRevisionReply) {
      await storage.execute(operation);
      loseRevisionReply = false;
      loseRecoveryRead = true;
      throw new AxiosError('Lost revision response', 'ECONNRESET');
    }
    if (operation.operation === 'get' && loseRecoveryRead) {
      loseRecoveryRead = false;
      throw new AxiosError('Lost recovery read', 'ECONNRESET');
    }
    if (operation.operation === 'run-revisions.read' && disconnectOnce
      && (operation.selector as { recordId?: string } | undefined)?.recordId ===
        workflowRunRevisionRecordIdV1(runId, accountId, 'continue-update')) {
      disconnectOnce = false;
      throw new AxiosError('Transport interrupted', 'ECONNRESET');
    }
    return await storage.execute(operation);
  } };
  const coordinate = (attempt: number) => workflowDaemonProcess({
    directory, storage: workerStorage, sessionInput, sessionStartup, action, encryption, credentials,
    detachedRun: { actionExecutor: unchangedExperimentMeasurement,
      buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) },
    prepareAcceptedWorkspaceTarget: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input, inspectLocation: git.inspectLocation }),
  })({
    runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness,
    acceptedEnvelope: storage.acceptedEnvelope()!, registerRunRevisionSubmission: submit => {
      submitRevision = submit;
      if (competingEdit) competingWrite = submit(competingEdit);
    },
  });
  const admitted = (blockId: string, trial: number) => storage.rows().map(({ index }) => openRowProgress(storage, index, runCrypto))
    .findLast(progress => progress.invocationPath.blockId === blockId && progress.invocationPath.scope.some(frame =>
      frame.kind === 'iteration' && frame.blockId === 'trials' && frame.index === trial - 1));
  const readEditor = async () => {
    const { editor } = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(await actions({
      actionId: 'workflow.run.get', input: { runId, includeEditableSteps: true }, context,
    }));
    if (editor?.kind !== 'available') throw new Error('Run editor is unavailable');
    return editor;
  };
  const editInput = (editor: Awaited<ReturnType<typeof readEditor>>, requestId: string, value: WorkflowJsonValue) => {
    const definition: WorkflowDefinitionV1 = { ...editor.definition, blocks: editor.definition.blocks.map(block =>
      block.kind === 'loop' && block.id === 'trials' ? { ...block, body: block.body.map(child =>
        child.kind === 'action' && child.id === 'what-counts-now'
          ? { ...child, input: { ...child.input, updates: { kind: 'literal', value } } } : child) } : block) };
    return { runId, requestId, expectedRevision: editor.revision, definition };
  };
  const update = (editor: Awaited<ReturnType<typeof readEditor>>, requestId: string, value: WorkflowJsonValue) =>
    actions({ actionId: 'workflow.run.update', context, input: editInput(editor, requestId, value) });
  const said = [{ id: 'pictures', text: 'Leave the pictures alone' }];
  const dontTryAgain = [{ id: 'images', tryName: 'Compress the product images' }];
  const running = coordinate(0);
  for (const { entered } of gates) {
    void entered.promise.catch(() => undefined);
    void running.then(result => entered.reject(new Error(
      `Run ended before a gated measurement (${result.state}: ${result.reason}, ${commandRules.length} measurements)`,
    )), entered.reject);
  }
  try {
    await gates[0]!.entered.promise;
    expect.soft(commandRules[2]).toEqual(admitted('what-counts-now', 2)?.result);
    const original = await readEditor();
    expect(original.steps).toContainEqual(expect.objectContaining({
      blockId: 'what-counts-now', remainingPieces: null, fields: expect.arrayContaining(['literalInputs']),
      literalInputNames: ['updates'],
    }));
    if (changesTarget) {
      expect(rowFor(storage, 'baseline-rule', runCrypto)?.lifecycle).toBe('completed');
      expect(original.steps).toContainEqual(expect.objectContaining({
        blockId: 'baseline-rule', remainingPieces: 0, fields: [],
      }));
      const { readExperimentEditor, readExperimentGoodEnough, withExperimentTarget, writeExperimentUpdates } =
        await import('../../../../../apps/ui/sources/sync/domains/workflows/experimentUpdates');
      const opened = readExperimentEditor(original);
      if (opened.kind !== 'open') throw new Error('Experiment editor is unavailable');
      const current = admitted('what-counts-now', 2)?.result;
      if (!current || typeof current !== 'object' || !('goodEnough' in current)) {
        throw new Error('The active round has no good-enough target');
      }
      const oldTarget = readExperimentGoodEnough({ goodEnough: current.goodEnough, ...opened.updates });
      if (!oldTarget) throw new Error('The active round has no good-enough target');
      const definition = writeExperimentUpdates(opened.definition, { ...opened.updates, said, dontTryAgain,
        goodEnough: withExperimentTarget(oldTarget, 250) });
      const mixedEdit: WorkflowDefinitionV1 = { ...definition, blocks: definition.blocks.map(block =>
        block.kind === 'action' && block.id === 'baseline-rule' ? { ...block, timeoutMs: 10_000 } : block) };
      await expect(actions({ actionId: 'workflow.run.update', context,
        input: { runId, expectedRevision: opened.revision, requestId: 'change-target-and-baseline', definition: mixedEdit },
      })).resolves.toEqual({ kind: 'needs_new_start', blockId: 'baseline-rule' });
      await expect(actions({ actionId: 'workflow.run.update', context,
        input: { runId, expectedRevision: opened.revision, requestId: 'change-target', definition },
      })).resolves.toEqual({ kind: 'accepted', revision: 1 });
    } else {
      await expect(update(original, 'add-notes', { said, dontTryAgain })).resolves.toEqual({ kind: 'accepted', revision: 1 });
    }
    await expect(update(original, 'stale-edit', {})).resolves.toEqual({ kind: 'stale_revision', revision: 1 });
    const updated = await readEditor();
    await expect(owner.execute({ actionId: 'workflow.run.update', context,
      input: editInput(updated, 'invalid-edit', { said, dontTryAgain: [{ id: 'images', text: 'Wrong field' }] }),
    })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await readEditor()).toEqual(updated);

    gates[0]!.release.resolve();
    await gates[1]!.entered.promise;
    const trial3 = admitted('what-counts-now', 3)?.result;
    expect(trial3).toMatchObject({ said, dontTryAgain });
    expect(commandRules[3]).toEqual(trial3);
    expect(prompts[1]).not.toContain(said[0]!.text);
    expect(prompts[2]).toContain(said[0]!.text);
    expect(prompts[2]).toContain(dontTryAgain[0]!.tryName);
    if (changesTarget) {
      gates[1]!.release.resolve();
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
      const target = { target: '250', name: condition.id };
      expect.soft(admitted('what-counts-now', 2)?.result).toMatchObject({ objective, conditions: [condition], goodEnough: condition });
      expect.soft(admitted('evaluate', 2)?.result).toMatchObject({ goodEnough: false });
      expect.soft(admitted('evaluate', 3)?.execution).toMatchObject({ kind: 'action', input: { rule: trial3 } });
      expect.soft(admitted('evaluate', 3)?.result).toMatchObject({ goodEnough: true,
        comparison: { candidates: [{ absolute: { conditions: [{ conditionId: condition.id, status: 'met' }] } }] } });
      expect.soft(prompts[1]).toContain(condition.name);
      expect.soft(prompts[2]).toContain('The current good-enough target is under 250 ms. It replaces any conflicting target in the original objective.');
      expect.soft(prompts[2]).toContain(objective);
      expect.soft(prompts[2]).not.toContain(condition.name);
      expect(trial3).toMatchObject({ goodEnough: target, conditions: [target] });
      return;
    }
    if (limitsOnly) {
      expect(updated.steps).toContainEqual(expect.objectContaining({
        blockId: 'trials', remainingPieces: null, fields: ['maxIterations', 'maxElapsedMs'],
        loopLimits: { maxIterations: maxTries, maxElapsedMs: 60_000 },
      }));
      const bounds = scenario === 'lowers time' ? { maxElapsedMs: 1 } : { maxIterations: scenario === 'raises tries' ? 5 : 2 };
      const definition: WorkflowDefinitionV1 = { ...updated.definition, blocks: updated.definition.blocks.map(block =>
        block.id === 'trials' && block.kind === 'loop' && block.repetition.kind === 'until'
          ? { ...block, repetition: { ...block.repetition, ...bounds } } : block) };
      const input = { runId, expectedRevision: updated.revision, requestId: 'change-limit', definition };
      await expect(actions({ actionId: 'workflow.run.update', context, input })).resolves.toEqual({ kind: 'accepted', revision: 2 });
      await expect(actions({ actionId: 'workflow.run.update', context, input })).resolves.toEqual({ kind: 'accepted', revision: 2 });
      expect((await readEditor()).steps).toContainEqual(expect.objectContaining({
        blockId: 'trials', loopLimits: { maxIterations: maxTries, maxElapsedMs: 60_000, ...bounds },
      }));
    }
    gates[1]!.release.resolve();
    await expect(running).resolves.toMatchObject({ state: limitsOnly ? 'succeeded' : 'waiting_for_review' });
    expect(admitted('evaluate', 3)?.execution).toMatchObject({ kind: 'action', input: { rule: trial3 } });
  } finally {
    for (const { release } of gates) release.resolve();
    await running;
  }

  if (limitsOnly) {
    const rounds = scenario === 'raises tries' ? 5 : 3;
    const trials = storage.rows().map(({ index }) => openRowProgress(storage, index, runCrypto))
      .find(progress => progress.invocationPath.blockId === 'trials' && progress.invocationPath.scope.length === 0);
    expect(trials?.container).toMatchObject({
      kind: 'loop', closing: { outcome: { kind: scenario === 'lowers time' ? 'time_limit' : 'exhausted', rounds } },
    });
    expect(admitted('what-counts-now', rounds)?.result).toMatchObject({ said, dontTryAgain });
    expect(admitted('what-counts-now', rounds + 1)).toBeUndefined();
    return;
  }
  const review = storage.rows().find(({ index }) => index.lifecycle === 'waiting_for_review'
    && openRowProgress(storage, index, runCrypto).invocationPath.blockId === 'ask-me')?.index;
  if (!review) throw new Error('Try 3 did not park for review');
  const earlierReason = scenario === 'continue with an earlier review reason' ? { code: 'invalid_result_contract' } : undefined;
  expect(openRowProgress(storage, review, runCrypto).reason).toEqual(earlierReason);
  const requestId = 'continue-update';
  let updateOperand;
  if (includesUpdate) {
    const editor = await readEditor();
    expect(editor.revision).toBe(1);
    if (scenario === 'continue with stale revision') {
      await update(editor, 'competing-edit', { said, dontTryAgain });
      expect(competingEdit?.revisionRecord.revision).toBe(2);
    }
    const { expectedRevision, definition } = editInput(editor, requestId, { said });
    const blocks = definition.blocks.map(block => {
      if (block.kind !== 'loop' || block.id !== 'trials' || block.repetition.kind !== 'until') return block;
      const body = refusal === 'needs_new_start' ? block.body.map(member => {
        if (member.kind !== 'group' || member.id !== 'trial-work') return member;
        return { ...member, body: member.body.map(versions => versions.kind === 'loop' && versions.id === 'candidates'
          ? { ...versions, body: versions.body.map(leaf => leaf.kind === 'step' && leaf.id === 'build'
            ? { ...leaf, retry: { maxAttempts: 2 } } : leaf) } : versions) };
      }) : block.body;
      return { ...block, repetition: { ...block.repetition, maxIterations: 5 }, body };
    });
    updateOperand = { requestId, expectedRevision, definition: { ...definition, blocks } };
  }
  const answer = { runId, invocation: { recordId: review.id }, expectedContentRevision: review.contentRevision,
    mode: 'use_result', value: 'continue', ...(updateOperand ? { update: updateOperand } : {}) };
  const answerContext = scenario === 'continue after answer approval'
    ? { ...context, approvedActionReplay: { artifactId: 'approved-answer' } }
    : context;
  const submitAnswer = () => actions({ actionId: 'workflow.run.invocations.complete_review', context: answerContext, input: answer });
  loseAnswerReply = true;
  await expect(submitAnswer()).resolves.toMatchObject({ disposition: 'completed', run: { state: 'queued' } });
  await expect(submitAnswer()).resolves.toMatchObject({ disposition: 'completed', run: { state: 'queued' } });
  const claim = (attempt: number) => storage.execute({ operation: 'transition', runId, parentAttempt: attempt,
    expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
  await claim(1);
  if (scenario === 'continue after pause and resume') {
    await storage.execute({ operation: 'pause', runId, expectedRevision: storage.run().revision });
    await expect(coordinate(1)).resolves.toMatchObject({ state: 'paused' });
    expect(storage.run().state).toBe('paused');
    await expect(storage.execute({ operation: 'run-revisions.read', runId,
      selector: { recordId: workflowRunRevisionRecordIdV1(runId, accountId, requestId) } }))
      .resolves.toMatchObject({ revisionRecord: null });
    expect(admitted('what-counts-now', 4)).toBeUndefined();
    await storage.execute({ operation: 'resume', runId, expectedRevision: storage.run().revision });
    await claim(2);
  }
  if (scenario === 'continue after transport loss') {
    disconnectOnce = true;
    await expect(coordinate(1)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    expect(admitted('what-counts-now', 4)).toBeUndefined();
    await claim(2);
    loseRevisionReply = true;
    await expect(coordinate(2)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    await expect(storage.execute({ operation: 'run-revisions.read', runId,
      selector: { recordId: workflowRunRevisionRecordIdV1(runId, accountId, requestId) } }))
      .resolves.toMatchObject({ revisionRecord: { revision: 2 } });
    expect(admitted('what-counts-now', 4)).toBeUndefined();
    await claim(3);
  }
  const finalAttempt = scenario === 'continue after transport loss' ? 3 : scenario === 'continue after pause and resume' ? 2 : 1;
  await expect(coordinate(finalAttempt)).resolves.toMatchObject({ state: 'succeeded' });
  const rejoined = await submitAnswer();
  expect(rejoined).toMatchObject({ disposition: 'completed', invocation: { id: review.id } });
  const reviewed = admitted('ask-me', 3);
  expect(reviewed?.result).toBeDefined();
  const revision = await storage.execute({ operation: 'run-revisions.read', runId,
    selector: { recordId: workflowRunRevisionRecordIdV1(runId, accountId, requestId) } }) as { revisionRecord?: WorkflowRunRevisionRecordV1 };
  if (refusal || !includesUpdate) {
    expect(reviewed?.reason?.code).toBe(refusal);
    expect(reviewed?.reason?.reviewUpdateRefused).toBe(refusal ? true : undefined);
    expect(admitted('what-counts-now', 4)?.result).toMatchObject({ said, dontTryAgain });
    expect(admitted('what-counts-now', 5)).toBeUndefined();
    expect(revision.revisionRecord).toBeNull();
    if (competingWrite) await expect(competingWrite).resolves.toEqual({ kind: 'accepted', revision: 2 });
    return;
  }
  expect(reviewed?.reason).toEqual(earlierReason);
  const acceptedRevision = openWorkflowRunRevisionRecordV1({ ...runCrypto, accountId, runId,
    selector: { recordId: workflowRunRevisionRecordIdV1(runId, accountId, requestId) }, revisionRecord: revision.revisionRecord });
  expect(acceptedRevision).toMatchObject({ kind: 'available', row: { revision: 2 },
    content: { settings: [{ blockId: 'trials' }, { blockId: 'what-counts-now' }],
      attribution: { editorAccountId: accountId, editedAtMs: Date.parse(storage.run().createdAt) } } });
  const retained = await storage.execute({ operation: 'run-revisions.read', runId, selector: { afterRevision: 0, throughRevision: 10 } });
  expect(retained).toMatchObject({ revisionRecords: [{ revision: 1 }, { revision: 2 }] });
  expect(admitted('what-counts-now', 5)).toBeDefined();
  const trial4 = admitted('what-counts-now', 4)?.result;
  expect(trial4).toMatchObject({ said });
  expect(trial4).not.toHaveProperty('dontTryAgain');
  expect(admitted('evaluate', 4)?.execution).toMatchObject({ kind: 'action', input: { rule: trial4 } });
  expect(commandRules[4]).toEqual(trial4);
  expect(prompts[3]).toContain(said[0]!.text);
  expect(prompts[3]).not.toContain(dontTryAgain[0]!.tryName);
}, 120_000);

const omissionDefinition = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
  version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks,
});

async function startRunForOmissionRepair(
  definition: WorkflowDefinitionV1,
  options: Pick<Parameters<typeof workflowDaemonProcess>[0], 'sessionInput' | 'action' | 'readLaunchProfile' | 'sessionStartup'>,
  readWorkflowDefinition?: Parameters<typeof sealDirectAccepted>[0]['readWorkflowDefinition'],
  afterStore?: (operation: Parameters<WorkflowRunStorageTestkit['execute']>[0]) => void,
  observeRecovery?: Parameters<typeof createWorkflowRunActionOwner>[0]['observeRecovery'],
  accounts?: Readonly<{ starter: string; editor: string }>,
) {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const starter = accounts?.starter ?? accountId;
  const editor = accounts?.editor ?? accountId;
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, readWorkflowDefinition, accountId: starter,
    ...(accounts ? { authenticatedStarterV1: { requestRef: 'initial-workflow-start', requester: { serverId: 'server-1', accountId: starter } } } : {}),
  });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId: starter, origin: { kind: 'direct' }, acceptedEnvelope });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const host = { ...storage, execute: async (...args: Parameters<typeof storage.execute>) => {
    if (args[0].operation === 'run-revisions.submit') {
      const { runId: editedRunId, requestId, revisionRecord } = args[0];
      const request = WorkflowRunRevisionSubmissionV1Schema.parse({ runId: editedRunId, requestId, revisionRecord });
      if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
      return await submitRevision({ ...request, editedAtMs: 42, editorAccountId: editor });
    }
    const result = await storage.execute(...args);
    afterStore?.(args[0]);
    return result;
  } };
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage: host, definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }), observeRecovery,
  });
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    workflowAction: createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: async () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner,
    }),
  });
  const context = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'safe-yolo',
    ...(accounts ? { runtimeAccountId: editor } : {}),
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const coordinate = (attempt: number, signal?: AbortSignal) =>
    workflowDaemonProcess({ directory, storage: host, accountId: starter, readWorkflowDefinition,
      ...(accounts ? { credentials: { token: 'starter-token', encryption: null } } : {}), ...options })({
      runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: currentness,
      acceptedEnvelope, signal, ...(accounts ? { machineAdmission: {
        actorAccountId: starter, custodianAccountId: accountId, machineId, installationId: 'fixture-installation',
        role: 'use' as const, encryptionMode: 'plain' as const,
      } } : {}), registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
  return { runId, storage, coordinate, owner, context, executor,
    edit: (expectedRevision: number, next: WorkflowDefinitionV1) => executor.execute(ActionIdSchema.parse('workflow.run.update'),
      { runId, requestId: `omission-repair-${expectedRevision}`, expectedRevision, definition: next }, context),
    read: () => executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context),
  };
}

function holdOmissionTurn(id: string, failures: Parameters<typeof sessionInputBoundary>[0] = {}) {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  return { started, release, input: sessionInputBoundary(failures, { onObserve: async localId => {
    if (localId === id) { started.resolve(); await release.promise; }
  } }) };
}


const insertedAgentInput = { kind: 'result', producer: { blockId: 'source', scope: { kind: 'current' } }, path: [] } as const;

it.each(['second editor', 'two restarts', 'refused Preset', 'omitted before start'] as const)(
  'materializes a newly inserted Agent for the Workflow starter: %s', async mode => {
    const source = step('source');
    const tail = step('tail');
    const starter = 'workflow-original-starter';
    const editor = 'workflow-other-editor';
    const sourceReady = Promise.withResolvers<void>();
    const letSourceFinish = Promise.withResolvers<void>();
    const agentReady = Promise.withResolvers<void>();
    const letAgentFinish = Promise.withResolvers<void>();
    const hold = async (gate: Promise<void>, signal?: AbortSignal) => {
      const stopped = Promise.withResolvers<void>();
      const abort = () => stopped.reject(signal?.reason);
      signal?.throwIfAborted();
      signal?.addEventListener('abort', abort, { once: true });
      try { await Promise.race([gate, stopped.promise]); }
      finally { signal?.removeEventListener('abort', abort); }
    };
    const sourceResult = 'The first Agent produced this result';
    const sessionInput = sessionInputBoundary({ source: { kind: 'final_text', text: sourceResult } }, { onObserve: async (id, signal) => {
      if (id === 'source') {
        sourceReady.resolve();
        await hold(letSourceFinish.promise, signal);
      }
      if (id === 'added') {
        agentReady.resolve();
        await hold(letAgentFinish.promise, signal);
      }
    } });
    const launches = vi.fn<WorkflowSessionStartup>(async () => ({ sessionId: 'inserted-session' }));
    const launchProfile = vi.fn(async () => LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION,
      id: 'starter-private-preset', name: 'Private Preset', createdAt: 1, updatedAt: 1 }));
    const heldFresh = step('held-fresh', { execution: { conversation: { kind: 'fresh' } },
      onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: false } } });
    const original = omissionDefinition([source, tail, heldFresh]);
    const inserted = step('added', { input: [insertedAgentInput], execution: {
      conversation: { kind: 'fresh' },
      ...(mode === 'refused Preset' ? { profileId: 'starter-private-preset' } : {}),
    } });
    const run = await startRunForOmissionRepair(original, {
      sessionInput, sessionStartup: launches, readLaunchProfile: launchProfile,
    }, undefined, undefined, undefined, { starter, editor });
    const reclaim = async (attempt: number) => run.storage.execute({ operation: 'transition', runId: run.runId,
      parentAttempt: attempt, expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
    const firstLifetime = new AbortController();
    const secondLifetime = new AbortController();
    const first = run.coordinate(0, firstLifetime.signal);
    void first.then(() => sourceReady.reject(new Error('Source turn was never observed')), sourceReady.reject);
    let second: typeof first | undefined;
    try {
      await sourceReady.promise;
      const edited = await run.edit(0, omissionDefinition([source, inserted, tail, heldFresh]));
      if (mode === 'refused Preset') {
        expect(edited).toMatchObject({ ok: true, result: { kind: 'needs_new_start' } });
        expect(launchProfile).not.toHaveBeenCalled();
      } else {
        expect(edited).toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
        const selector = { recordId: workflowRunRevisionRecordIdV1(run.runId, editor, 'omission-repair-0') };
        const retained = await run.storage.execute({ operation: 'run-revisions.read', runId: run.runId, selector });
        expect(openWorkflowRunRevisionRecordV1({ mode: 'plain', accountId: starter, runId: run.runId, selector,
          revisionRecord: (retained as { revisionRecord?: unknown }).revisionRecord })).toMatchObject({
          kind: 'available', content: { attribution: { editorAccountId: editor } },
        });
        expect(launches).not.toHaveBeenCalled();
      }
      if (mode === 'omitted before start') {
        await expect(run.edit(1, original)).resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
      }
      if (mode === 'two restarts') {
        firstLifetime.abort(new WorkflowRuntimeInterruption());
        await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await reclaim(1);
        second = run.coordinate(1, secondLifetime.signal);
        void second.then(() => agentReady.reject(new Error('Inserted Agent turn was never observed')), agentReady.reject);
        letSourceFinish.resolve();
        await agentReady.promise;
        secondLifetime.abort(new WorkflowRuntimeInterruption());
        await expect(second).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await reclaim(2);
      }
      letSourceFinish.resolve();
      letAgentFinish.resolve();
      await expect(mode === 'two restarts' ? run.coordinate(2) : first).resolves.toMatchObject({ state: 'succeeded' });
      expect(openRowProgress(run.storage, rowFor(run.storage, 'source')!).result).toBe(sourceResult);
      expect(rowFor(run.storage, 'tail')?.lifecycle).toBe('completed');
      if (mode === 'refused Preset' || mode === 'omitted before start') {
        expect(launches).not.toHaveBeenCalled();
        expect(rowFor(run.storage, 'added')).toBeUndefined();
      } else {
        expect(launches).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          actionAdmission: expect.objectContaining({ context: expect.objectContaining({
            actionCaller: expect.objectContaining({ authenticatedStarterV1: { requestRef: 'initial-workflow-start',
              requester: { serverId: 'server-1', accountId: starter } } }),
          }) }),
        }));
        const inputs = sessionInput.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === 'added');
        expect(inputs).toHaveLength(1);
        expect(inputs[0]![0].text).toContain(sourceResult);
        expect(rowFor(run.storage, 'added')?.lifecycle).toBe('completed');
      }
    } finally {
      letSourceFinish.resolve();
      letAgentFinish.resolve();
      await Promise.allSettled([first, second]);
    }
  });

it.each(['sign-in', 'Saved Secret', 'approval profile', 'folder', 'transcript Action', 'Code',
  'Wait with the chat of the Run', 'Agent with the chat of the Run', 'Wait with a chat named by a step', 'Wait with the Discussion of the Run',
  'Agent with an attachment', 'Agent with an image by id', 'Agent with a skill'] as const)(
  'refuses a second editor inserting an unheld %s', async choice => {
    const source = step('source');
    const producedSessionId = 'session-named-by-the-preceding-agent';
    const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: producedSessionId } });
    const launches = vi.fn<WorkflowSessionStartup>(async () => ({ sessionId: 'do-not-launch' }));
    const readTranscript = vi.fn(async () => { throw new Error('Unheld transcript access'); });
    const engine = buildBackendTargetKeyV2(agentTarget);
    const operand = {
      'sign-in': { modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: engine,
        providerConnectionId: 'unheld-provider-connection', modelId: 'work-model' } } },
      'Saved Secret': { secretReferenceOverlay: { v: 1, bindings: {
        API_KEY: { ref: 'happier:shared-secret:v1:unheld-secret', revision: 1 },
      } } },
      'approval profile': { approvalProfileId: 'broader-approval-profile' },
      folder: { organizationPlacement: { folderId: 'unheld-folder', tagIds: [] } },
    };
    const wait = (input: NonNullable<WorkflowStep['input']>[number]): WorkflowDefinitionV1['blocks'][number] => ({ kind: 'wait', id: 'added',
      document: { text: 'Is this right?', references: [], attachments: [] }, input: [input], result: { kind: 'text' } });
    const fresh = { execution: { conversation: { kind: 'fresh' } } } as const;
    const reads = {
      'Wait with the chat of the Run': wait({ kind: 'session_context', recentTurns: 200 }),
      'Agent with the chat of the Run': step('added', { input: [{ kind: 'session_context', recentTurns: 200 }],
        execution: { conversation: { kind: 'fresh' } } } as Partial<WorkflowStep>),
      'Wait with a chat named by a step': wait({ kind: 'session_context', recentTurns: 200, session: insertedAgentInput }),
      'Wait with the Discussion of the Run': wait({ kind: 'discussion_context', scope: 'so_far' }),
      'Agent with an attachment': step('added', { ...fresh, document: { text: 'Look at this', references: [], attachments: [
        buildComposerExpressionAttachmentV1({ kind: 'pack_asset', packId: 'pack', assetId: 'asset', version: '1', label: 'Somebody else’s' }, ComposerAttachmentInstanceIdV1Schema.parse(randomUUID()), 'Task'),
      ] } } as Partial<WorkflowStep>),
      'Agent with an image by id': step('added', { ...fresh, input: [], imageInputs: [insertedAgentInput] } as Partial<WorkflowStep>),
      'Agent with a skill': step('added', { ...fresh, document: { text: 'Use it', attachments: [],
        references: [{ kind: 'happier.skill', ref: 'skill:private-notes', token: '@private-notes' }] } } as Partial<WorkflowStep>),
    };
    const added: WorkflowDefinitionV1['blocks'][number] = choice in reads ? reads[choice as keyof typeof reads] : choice === 'transcript Action'
      ? { kind: 'action', id: 'added', actionId: 'session.transcript.get', input: { sessionId: insertedAgentInput } }
      : choice === 'Code'
        ? { kind: 'code', id: 'added', input: [insertedAgentInput], code: 'return { value: input };', timeoutMs: 3_000 }
        : step('added', { input: [insertedAgentInput], execution: { conversation: { kind: 'fresh' }, ...operand[choice as keyof typeof operand] } } as Partial<WorkflowStep>);
    const heldFresh = step('held-fresh', { execution: { conversation: { kind: 'fresh' } },
      onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: false } } });
    const run = await startRunForOmissionRepair(omissionDefinition([source, heldFresh]), { sessionInput: held.input, sessionStartup: launches,
      action: { executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), sessionTranscriptGet: readTranscript }),
        buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true,
          serverId: 'server-1', runtimeAccountId: 'workflow-original-starter' }),
        observeRun: async () => { throw new Error('Leaf must not start a detached Run'); } },
    }, undefined, undefined, undefined, { starter: 'workflow-original-starter', editor: 'workflow-other-editor' });
    const running = run.coordinate(0);
    void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
    try {
      await held.started.promise;
      expect.soft(await run.edit(0, omissionDefinition([source, added, heldFresh]))).toMatchObject({
        ok: true, result: { kind: 'needs_new_start' },
      });
    } finally { held.release.resolve(); await running; }
    expect(launches).not.toHaveBeenCalled();
    expect(readTranscript).not.toHaveBeenCalled();
    expect(rowFor(run.storage, added.id)).toBeUndefined();
    expect(openRowProgress(run.storage, rowFor(run.storage, source.id)!).result).toBe(producedSessionId);
  },
);

it('runs the reworded inserted Agent with the real preceding result', async () => {
  const source = step('source');
  const actualResult = 'Prepared by the preceding Agent';
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: actualResult } });
  const added = step('added', { input: [insertedAgentInput] });
  const run = await startRunForOmissionRepair(omissionDefinition([source]), { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([source, added])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    await expect(run.read()).resolves.toMatchObject({ ok: true, result: {
      editor: { steps: expect.arrayContaining([expect.objectContaining({ blockId: added.id,
        fields: expect.arrayContaining(['instructions']), remainingPieces: 1 })]) },
    } });
    await expect(run.edit(1, omissionDefinition([source, { ...added, document: { ...added.document, text: 'Reworded Agent' } }])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
  } finally { held.release.resolve(); await running; }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(held.input.enqueue.mock.calls[1]?.[0].text).toContain(actualResult);
  expect(leafLabel(held.input.enqueue.mock.calls[1]![0].text)).toBe('Reworded Agent');
  expect(openRowProgress(run.storage, rowFor(run.storage, added.id)!).definitionRevision).toBe(2);
});

it('counts present steps before and after the coordinator restarts with a Run edit', async () => {
  const source = step('source');
  const omitted = step('omitted');
  const added = step('added', { input: [insertedAgentInput] });
  const sourceReady = Promise.withResolvers<void>();
  const finishSource = Promise.withResolvers<void>();
  const startedAdded = Promise.withResolvers<void>();
  const finishAdded = Promise.withResolvers<void>();
  const lifetime = new AbortController();
  const stopped = Promise.withResolvers<void>();
  lifetime.signal.addEventListener('abort', () => stopped.resolve(), { once: true });
  const sessionInput = sessionInputBoundary({ source: { kind: 'final_text', text: 'Result produced before restart' } }, {
    onObserve: async (id, signal) => {
      if (id === 'source') {
        sourceReady.resolve();
        await Promise.race([finishSource.promise, stopped.promise]);
        signal?.throwIfAborted();
      } else if (id === 'added') {
        startedAdded.resolve();
        await finishAdded.promise;
      }
    },
  });
  const run = await startRunForOmissionRepair(omissionDefinition([source, omitted]), { sessionInput });
  const readProgress = async () => {
    const read = await run.read();
    expect(read.ok).toBe(true);
    if (!read.ok) throw new Error('Run details unavailable');
    const { run: summary } = WorkflowRunGetResultV1Schema.parse(read.result);
    return { state: summary.state, progress: summary.stepProgress };
  };
  const first = run.coordinate(0, lifetime.signal);
  void first.then(() => sourceReady.reject(new Error('Source turn was never observed')), sourceReady.reject);
  let restarted: typeof first | undefined;
  try {
    await sourceReady.promise;
    await expect(readProgress()).resolves.toMatchObject({ state: 'running', progress: { total: 2, completed: 0 } });
    await expect(run.edit(0, omissionDefinition([source, added, omitted])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    await expect.soft(readProgress()).resolves.toMatchObject({ state: 'running', progress: { total: 3, completed: 0 } });
    await expect(run.edit(1, omissionDefinition([source, added])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
    await expect.soft(readProgress()).resolves.toMatchObject({ state: 'running', progress: { total: 2, completed: 0 } });
    lifetime.abort(new WorkflowRuntimeInterruption());
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
      expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
    restarted = run.coordinate(1);
    void restarted.then(() => startedAdded.reject(new Error('Inserted Agent turn was never observed')), startedAdded.reject);
    finishSource.resolve();
    await startedAdded.promise;
    await expect.soft(readProgress()).resolves.toMatchObject({ state: 'running', progress: { total: 2, completed: 1 } });
    finishAdded.resolve();
    await expect(restarted).resolves.toMatchObject({ state: 'succeeded' });
    await expect.soft(readProgress()).resolves.toMatchObject({ state: 'succeeded', progress: { total: 2, completed: 2, skipped: 0 } });
  } finally {
    lifetime.abort(new WorkflowRuntimeInterruption());
    finishSource.resolve();
    finishAdded.resolve();
    await Promise.allSettled(restarted ? [first, restarted] : [first]);
  }
});

it('shows a completed inserted Agent in Workflow Run details for owners and viewers', async () => {
  const source = step('source');
  const tail = step('tail');
  const sourceResult = 'Prepared by the original step';
  const addedResult = 'Completed by the inserted step';
  const held = holdOmissionTurn('source', {
    source: { kind: 'final_text', text: sourceResult },
    added: { kind: 'final_text', text: addedResult },
  });
  const added = step('added', { name: 'New inspection', input: [insertedAgentInput] });
  const definition = omissionDefinition([source, tail]);
  const run = await startRunForOmissionRepair(definition, { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.owner.execute({ actionId: 'workflow.run.get', input: { runId: run.runId }, context: run.context }))
      .resolves.not.toHaveProperty('revisedDefinition');
    await expect(run.edit(0, omissionDefinition([source, added, tail])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { held.release.resolve(); await running; }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(held.input.enqueue.mock.calls.find(([request]) => leafLabel(request.text) === 'added')?.[0].text).toContain(sourceResult);

  const ownerDetail = await run.owner.execute({ actionId: 'workflow.run.get',
    input: { runId: run.runId, includeEditableSteps: true }, context: run.context });
  expect(ownerDetail).toMatchObject({ editor: { kind: 'unavailable', reason: 'ineligible_state' },
    definition: { blocks: [{ id: 'source' }, { id: 'tail' }] } });

  const viewerAccount = 'workflow-view-only-account';
  const viewer = createWorkflowRunActionOwner({
    resolveAccountId: async () => viewerAccount,
    definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    storage: { ...run.storage, execute: async operation => {
      const result = await run.storage.execute(operation);
      // Home's authorized read for this viewer carries the same plain content with view access.
      if (result && typeof result === 'object' && 'keyCensus' in result && result.keyCensus
        && typeof result.keyCensus === 'object') {
        return { ...result, keyCensus: { ...result.keyCensus, access: 'view' } };
      }
      return result;
    } },
  });
  const viewerContext = { ...run.context, surface: 'ui' as const, authority: 'present_user' as const,
    runtimeAccountId: viewerAccount };
  const viewerDetail = await viewer.execute({ actionId: 'workflow.run.get', input: { runId: run.runId }, context: viewerContext });
  expect(viewerDetail).toMatchObject({ callerAccess: { canEdit: false }, run: { state: 'succeeded' },
    definition: { blocks: [{ id: 'source' }, { id: 'tail' }] } });
  expect(viewerDetail).not.toHaveProperty('editor');
  const invocations = await viewer.execute({ actionId: 'workflow.run.invocations.list',
    input: { runId: run.runId, includeContent: true }, context: viewerContext });
  expect(invocations).toMatchObject({ invocationDetails: expect.arrayContaining([expect.objectContaining({
    progress: expect.objectContaining({ invocationPath: expect.objectContaining({ blockId: added.id }), result: addedResult }),
  })]) });
  const revisedBlocks = [{ id: 'source' }, { id: 'added', name: 'New inspection' }, { id: 'tail' }];
  expect(ownerDetail).toMatchObject({ revisedDefinition: { blocks: revisedBlocks } });
  expect(viewerDetail).toMatchObject({ revisedDefinition: { blocks: revisedBlocks } });
  const insertedLeaf = { sourceKey: '$root', blockId: added.id, selection: { agentTarget } };
  expect.soft(ownerDetail).toMatchObject({ insertedStepLeaves: [insertedLeaf] });
  expect.soft(viewerDetail).toMatchObject({ insertedStepLeaves: [insertedLeaf] });
});

it('queues an inserted Agent until a piece with its real preceding result has room to start', async () => {
  const sourcesReady = Promise.withResolvers<void>();
  const letSourcesFinish = Promise.withResolvers<void>();
  const agentReady = Promise.withResolvers<void>();
  const letAgentFinish = Promise.withResolvers<void>();
  const source = step('source');
  const added = step('added', { oneAtATime: true, input: [insertedAgentInput] });
  const loop = { kind: 'loop', id: 'pieces', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
    items: { kind: 'literal', value: [1, 2] } }, body: [source] } satisfies WorkflowDefinitionV1['blocks'][number];
  const sessionInput = sessionInputBoundary({ source: { kind: 'final_text', text: 'Ready from the preceding Agent' } },
    { onObserve: async id => {
      if (id === 'source') { sourcesReady.resolve(); await letSourcesFinish.promise; }
      if (id === 'added') { agentReady.resolve(); await letAgentFinish.promise; }
    } });
  const run = await startRunForOmissionRepair(omissionDefinition([loop]), { sessionInput });
  const running = run.coordinate(0);
  void running.then(() => {
    sourcesReady.reject(new Error('Source turn was never observed'));
    agentReady.reject(new Error('Inserted Agent turn was never observed'));
  }, error => { sourcesReady.reject(error); agentReady.reject(error); });
  void agentReady.promise.catch(() => undefined);
  const addedRows = () => run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === 'added');
  try {
    await sourcesReady.promise;
    await expect(run.edit(0, omissionDefinition([{ ...loop, body: [source, added] }])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    letSourcesFinish.resolve();
    await agentReady.promise;
    await vi.waitFor(() => expect(addedRows().map(({ index }) => index.lifecycle).sort()).toEqual(['running', 'waiting_for_capacity']));
    expect(sessionInput.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === 'added')).toHaveLength(1);
  } finally { letSourcesFinish.resolve(); letAgentFinish.resolve(); await running; }
  expect(addedRows().map(({ index }) => index.lifecycle)).toEqual(['completed', 'completed']);
  const inputs = sessionInput.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === 'added');
  expect(inputs).toHaveLength(2);
  for (const [request] of inputs) expect(request.text).toContain('Ready from the preceding Agent');
});

it.each(['action', 'code'] as const)('materializes an inserted %s against the preceding Agent result', async kind => {
  const source = step('source');
  const actualResult = 'request-produced-by-source';
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: actualResult } });
  const actionInput = {
    v: 1, browserSessionId: 'browser-session', viewId: 'view', navigationGeneration: 1, requestedBy: 'agent',
    requesterRef: { kind: 'workflow', id: 'added' }, actionKind: 'waitFor', timeoutMs: 5_000,
    payload: { locator: 'text=Ready' },
  };
  const block: WorkflowDefinitionV1['blocks'][number] = kind === 'action'
    ? { kind, id: 'added', actionId: 'browser.automation.waitFor', input: {
      ...Object.fromEntries(Object.entries(actionInput).map(([field, value]) => [field, { kind: 'literal', value }])),
      automationRequestId: insertedAgentInput,
    } }
    : { kind, id: 'added', input: [insertedAgentInput], code: 'return { value: input };', timeoutMs: 3_000 };
  const runtimeActionExecute = vi.fn(async () => ({
    v: 1, automationRequestId: actualResult, status: 'succeeded',
    durationMs: 1, adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
    navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0,
  }));
  const run = await startRunForOmissionRepair(omissionDefinition([source]), { sessionInput: held.input, action: {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true,
      serverId: 'server-1', runtimeAccountId: accountId }),
    observeRun: async () => { throw new Error('Leaf must not start a detached Run'); },
  } });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([source, block])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { held.release.resolve(); await running; }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  const retained = openRowProgress(run.storage, rowFor(run.storage, block.id)!);
  expect(retained.definitionRevision).toBe(1);
  if (kind === 'action') {
    expect(runtimeActionExecute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ actionId: 'browser.automation.waitFor',
        input: expect.objectContaining({ automationRequestId: actualResult }) }));
  } else {
    expect(retained.result).toEqual({ value: actualResult });
  }
});

it('replays the starter-approved inserted Action using the result of the preceding Agent', async () => {
  const source = step('source');
  const message = 'Produced by the preceding Agent';
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: message } });
  const actionId = 'webhooks.call';
  const webhook = { kind: 'action', id: 'added', actionId, input: {
    url: { kind: 'literal', value: 'https://example.test/workflow' }, body: insertedAgentInput,
  } } satisfies WorkflowDefinitionV1['blocks'][number];
  const artifactId = 'inserted-action-approval';
  let approval: ApprovalRequest | null = null;
  let readReplay: ReturnType<typeof createWorkflowActionReplayPolicyReader>;
  const webhookCall = vi.fn<NonNullable<Parameters<typeof createActionExecutor>[0]['webhookCall']>>(async (input, context) => {
    expect(input.body).toBe(message);
    expect.soft(await readReplay(context)).toMatchObject({
      actionCaller: { kind: 'workflowRun', runId: run.runId,
        authenticatedStarterV1: { requester: { accountId, serverId: 'server-1' } } },
    });
    return { status: 200, body: 'received' };
  });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), webhookCall,
    approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
    approvalsGet: async () => approval,
    approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
    isApprovalExecutionOriginCurrent: async () => true,
  });
  const run = await startRunForOmissionRepair(omissionDefinition([source]), { sessionInput: held.input, action: {
    executor,
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), serverId: 'server-1',
      serverIdentityId: 'server-1', runtimeAccountId: accountId, actionsSettings: ActionsSettingsV1Schema.parse({
        v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
      }) }),
    observeApproval: async ({ artifactId, onApproved }) => {
      expect.soft(approval).toMatchObject({ actionId, actionArgs: { body: message }, status: 'open' });
      expect(webhookCall).not.toHaveBeenCalled();
      await onApproved?.();
      await expect(executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
        { surface: 'ui', authority: 'present_user', serverId: 'server-1', serverIdentityId: 'server-1', runtimeAccountId: accountId }))
        .resolves.toMatchObject({ ok: true });
      if (!approval) throw new Error('Missing recorded approval');
      const recorded = buildActionExecuteResultFromRecordedApprovalExecution(approval);
      if (!recorded) throw new Error('Approval replay did not settle');
      return recorded;
    },
    observeRun: async () => { throw new Error('The webhook does not start a detached Run'); },
  } }, undefined, undefined, undefined, { starter: accountId, editor: accountId });
  readReplay = createWorkflowActionReplayPolicyReader(createWorkflowActionAdmissionReader({
    storage: run.storage, nativeAccountId: accountId, resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
  }), async execution => buildWorkflowActionContext(execution));
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([source, webhook])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { held.release.resolve(); await running; }
  const outcome = await running;
  const row = rowFor(run.storage, webhook.id);
  const progress = row && openRowProgress(run.storage, row);
  expect(outcome, JSON.stringify({ outcome, progress, approval })).toMatchObject({ state: 'succeeded' });
  expect(webhookCall).toHaveBeenCalledTimes(1);
  expect(openRowProgress(run.storage, rowFor(run.storage, webhook.id)!)).toMatchObject({
    definitionRevision: 1, result: { status: 200, body: 'received' },
  });
});

it('leaves the preceding Agent result intact when an inserted child Workflow is refused', async () => {
  const source = step('source');
  const actualResult = 'Prepared by the preceding Agent';
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: actualResult } });
  const call = { kind: 'workflow', id: 'added', workflowRef: 'builtin:child',
    input: { prepared: insertedAgentInput } } satisfies WorkflowDefinitionV1['blocks'][number];
  const child: WorkflowDefinitionV1 = {
    ...omissionDefinition([step('child', { input: [{ kind: 'input', name: 'prepared' }] })]),
    inputs: [{ name: 'prepared', valueType: 'string', required: true }],
  };
  const run = await startRunForOmissionRepair(omissionDefinition([source]), { sessionInput: held.input },
    async () => ({ definition: child }));
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([source, call])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'unsupported_change' } });
  } finally { held.release.resolve(); await running; }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(held.input.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['source']);
  expect(rowFor(run.storage, call.id)).toBeUndefined();
});

it.each(['next always', 'next failure', 'previous failure', 'cleanup walk'] as const)(
  'crosses omitted Workflow neighbors for %s', async mode => {
    const source = step('source');
    const target = { ...step('omit'), ...(mode === 'next always' ? { runWhen: 'always' as const }
      : mode === 'next failure' ? { runWhen: 'failure' as const } : {}) };
    const cleanup = { ...step('first-cleanup'), runWhen: 'always' as const };
    const last = mode === 'previous failure' ? { ...step('last'), runWhen: 'failure' as const }
      : mode === 'cleanup walk' ? { ...step('last'), runWhen: 'always' as const } : step('last');
    const blocks = [source, ...(mode === 'cleanup walk' ? [cleanup] : []), target, last];
    const held = holdOmissionTurn('source', { source: 'failed' });
    const run = await startRunForOmissionRepair(omissionDefinition(blocks), { sessionInput: held.input });
    const running = run.coordinate(0);
    void running.catch(held.started.reject);
    try {
      await held.started.promise;
      await expect(run.edit(0, omissionDefinition(blocks.filter(block => block.id !== target.id))))
        .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    } finally { held.release.resolve(); }
    // An unhandled Session failure stays available for explicit recovery.
    const expectedState = mode === 'previous failure' ? 'succeeded' : mode === 'cleanup walk' ? 'failed' : 'interrupted';
    await expect(running).resolves.toMatchObject({ state: expectedState });
    expect(rowFor(run.storage, 'source')?.lifecycle).toBe('failed');
    expect(rowFor(run.storage, 'last')?.lifecycle).toBe(
      mode === 'previous failure' || mode === 'cleanup walk' ? 'completed' : undefined);
    expect(rowFor(run.storage, 'omit')).toBeUndefined();
  });

it.each(['without replacement', 'with an inserted handler'] as const)('hands off a failure when its handler is left out before admission: %s', async mode => {
  const source = step('source');
  const handler = { kind: 'action', id: 'omit', actionId: 'browser.automation.waitFor', runWhen: 'failure', input: {
    v: { kind: 'literal', value: 1 }, automationRequestId: { kind: 'literal', value: 'handler' },
    browserSessionId: { kind: 'literal', value: 'browser-session' }, viewId: { kind: 'literal', value: 'view' },
    navigationGeneration: { kind: 'literal', value: 1 }, requestedBy: { kind: 'literal', value: 'agent' },
    requesterRef: { kind: 'literal', value: { kind: 'workflow', id: 'handler' } },
    actionKind: { kind: 'literal', value: 'waitFor' }, timeoutMs: { kind: 'literal', value: 5000 },
    payload: { kind: 'literal', value: { locator: 'text=Ready' } },
  } } satisfies WorkflowDefinitionV1['blocks'][number];
  const last = step('last');
  const question = { kind: 'wait', id: 'replacement', runWhen: 'failure',
    document: { text: 'Can the Run recover?', references: [], attachments: [] },
    result: { kind: 'text' } } satisfies WorkflowDefinitionV1['blocks'][number];
  const waiting = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<void>();
  const run = await startRunForOmissionRepair(omissionDefinition([source, handler, last]), {
    sessionInput: sessionInputBoundary({ source: 'failed' }),
    action: {
      executor: createActionExecutor(createUnavailableActionTransportDeps()),
      buildContext: async execution => {
        waiting.resolve();
        await prepared.promise;
        return { ...buildWorkflowActionContext(execution), bypassApprovals: true };
      },
      observeRun: async () => { throw new Error('A left-out Action must not start'); },
    },
  });
  const running = run.coordinate(0);
  void running.then(() => waiting.reject(new Error('The handler was not prepared')), waiting.reject);
  try {
    await waiting.promise;
    await expect(run.edit(0, omissionDefinition([source, ...(mode === 'with an inserted handler' ? [question] : []), last])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { prepared.resolve(); }
  await expect(running).resolves.toMatchObject({
    state: mode === 'without replacement' ? 'failed' : 'waiting_for_review',
  });
  if (mode === 'with an inserted handler') {
    expect(rowFor(run.storage, question.id)?.lifecycle).toBe('waiting_for_review');
  }
  expect(rowFor(run.storage, 'last')).toBeUndefined();
});

it.each(['retained', 'left out'] as const)('hands off a failure when an inserted handler is %s', async mode => {
  const source = step('source');
  const last = step('last');
  const question = { kind: 'wait', id: 'handler', runWhen: 'failure',
    document: { text: 'Can the Run recover?', references: [], attachments: [] },
    result: { kind: 'text' } } satisfies WorkflowDefinitionV1['blocks'][number];
  const before = omissionDefinition([source, last]);
  const held = holdOmissionTurn('source', { source: 'failed' });
  const run = await startRunForOmissionRepair(before, { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('The source did not start')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([source, question, last])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    if (mode === 'left out') {
      await expect(run.edit(1, before))
        .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
    }
  } finally { held.release.resolve(); }
  // The source is still recoverable when it fails with no handler. A former
  // handler must never let the ordinary successor execute past that failure.
  await expect(running).resolves.toMatchObject({ state: mode === 'retained' ? 'waiting_for_review' : 'interrupted' });
  expect(rowFor(run.storage, source.id)?.lifecycle).toBe('failed');
  expect(rowFor(run.storage, question.id)?.lifecycle).toBe(mode === 'retained' ? 'waiting_for_review' : undefined);
  expect(rowFor(run.storage, last.id)).toBeUndefined();
});

it('retries the result consumer on its admitted revision after inserting two questions', async () => {
  const source = step('source');
  const target = step('target');
  const firstQuestion = { kind: 'wait', id: 'question-one',
    document: { text: 'What should the next step read?', references: [], attachments: [] },
    input: [{ kind: 'result', producer: { blockId: source.id, scope: { kind: 'current' } }, path: [] }],
    result: { kind: 'text' } } satisfies WorkflowDefinitionV1['blocks'][number];
  const secondQuestion = { ...firstQuestion, id: 'question-two' };
  const consumer = { ...target, input: [{ kind: 'result', producer: { blockId: firstQuestion.id, scope: { kind: 'current' } }, path: [] }] } satisfies WorkflowStep;
  const sourceStarted = Promise.withResolvers<void>();
  const letSourceFinish = Promise.withResolvers<void>();
  const targetStarted = Promise.withResolvers<void>();
  const letTargetFail = Promise.withResolvers<void>();
  const input = sessionInputBoundary({ target: 'failed' }, { onObserve: async id => {
    if (id === 'source') {
      sourceStarted.resolve();
      await letSourceFinish.promise;
    }
    if (id === 'target') {
      targetStarted.resolve();
      await letTargetFail.promise;
    }
  } });
  const enqueue = input.enqueue.getMockImplementation()!;
  input.enqueue.mockImplementation(async request => {
    const reply = await enqueue(request);
    if (reply.localId !== 'target') return reply;
    const previouslyShipped = input.enqueue.mock.calls.filter(([call]) => leafLabel(call.text) === 'target').length;
    return previouslyShipped === 1 ? reply : { ...reply, localId: 'target-retry' };
  });
  const run = await startRunForOmissionRepair(omissionDefinition([source, target]), { sessionInput: input },
    undefined, undefined, async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }));
  const reclaim = async (attempt: number) => run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: attempt,
    expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
  const initial = run.coordinate(0);
  void initial.then(() => sourceStarted.reject(new Error('Source did not start')), sourceStarted.reject);
  try {
    await sourceStarted.promise;
    await expect(run.edit(0, omissionDefinition([source, firstQuestion, consumer])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { letSourceFinish.resolve(); }
  await expect(initial).resolves.toMatchObject({ state: 'waiting_for_review' });
  const openedQuestion = rowFor(run.storage, firstQuestion.id)!;
  await expect(run.executor.execute(ActionIdSchema.parse('workflow.run.invocations.complete_review'), {
    runId: run.runId, invocation: { recordId: openedQuestion.id }, expectedContentRevision: openedQuestion.contentRevision,
    mode: 'use_result', value: 'answer retained for retry',
  }, { ...run.context, surface: 'ui' })).resolves.toMatchObject({ ok: true });
  await reclaim(1);
  const middle = run.coordinate(1);
  void middle.then(() => targetStarted.reject(new Error('Target did not start')), targetStarted.reject);
  try {
    await targetStarted.promise;
    await expect(run.edit(1, omissionDefinition([source, firstQuestion, consumer, secondQuestion])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
  } finally { letTargetFail.resolve(); }
  await expect(middle).resolves.toMatchObject({ state: 'interrupted' });
  const prior = rowFor(run.storage, target.id)!;
  const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await run.owner.execute({
    actionId: 'workflow.run.invocations.get', input: { runId: run.runId, invocationId: prior.id }, context: run.context,
  }));
  const retry = details.invocation.recoveryAvailability?.retry;
  expect(retry).toMatchObject({ kind: 'available' });
  if (retry?.kind !== 'available') throw new Error('Expected the middle consumer to be retryable');
  await expect(run.owner.execute({ actionId: 'workflow.run.invocations.retry', context: run.context, input: {
    runId: run.runId, expectedRevision: run.storage.run().revision, invocation: { recordId: prior.id },
    causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
  } })).resolves.toMatchObject({ disposition: 'accepted' });
  vi.mocked(axios.get).mockImplementation(async (url) => {
    if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending`) {
      return { status: 200, data: { pending: [] } };
    }
    return readSessionReadiness(url);
  });
  vi.mocked(axios.post).mockImplementation(async (url, body) => {
    if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending/target/withdraw`) {
      return { status: 200, data: { outcome: 'already_delivered' } };
    }
    return writeSessionReadiness(url, body);
  });
  await reclaim(2);
  await expect(run.coordinate(2)).resolves.toMatchObject({ state: 'waiting_for_review' });
  const retried = run.storage.rows().find(({ index }) => index.attempt === '1')?.index;
  expect(retried?.lifecycle).toBe('completed');
  expect(openRowProgress(run.storage, retried!)).toMatchObject({
    definitionRevision: encodeWorkflowRunDefinitionRevisionV1(1), input: { input: ['answer retained for retry'] },
  });
  expect(input.enqueue.mock.calls.filter(([call]) => leafLabel(call.text) === 'target').map(([call]) => call.text))
    .toEqual([expect.stringContaining('answer retained for retry'), expect.stringContaining('answer retained for retry')]);
  expect(rowFor(run.storage, secondQuestion.id)?.lifecycle).toBe('waiting_for_review');
});

it('reclaims a pending retry pinned before a Workflow omission', async () => {
  const source = step('source', { result: { kind: 'json',
    schema: { type: 'object', properties: { locator: { type: 'string' } }, required: ['locator'] } } });
  const input = {
    v: 1, automationRequestId: 'retry-omission', browserSessionId: 'browser-session', viewId: 'view',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: 'retry-omission' },
    actionKind: 'waitFor', timeoutMs: 5000,
  };
  const target: WorkflowDefinitionV1['blocks'][number] = {
    kind: 'action', id: 'target', actionId: 'browser.automation.waitFor', timeoutMs: 1_000,
    retry: { maxAttempts: 2, allowSideEffects: true },
    input: { ...Object.fromEntries(Object.entries(input).map(([name, value]) => [name, { kind: 'literal', value }])),
      payload: { kind: 'result', producer: { blockId: source.id, scope: { kind: 'current' } }, path: [] } },
  };
  const lifetime = new AbortController();
  const started = Promise.withResolvers<void>();
  const firstStopped = Promise.withResolvers<void>();
  const dispatched: unknown[] = [];
  const runtimeActionExecute = async (request: Parameters<NonNullable<Parameters<typeof createActionExecutor>[0]['runtimeActionExecute']>>[0]) => {
    dispatched.push(request.input);
    if (dispatched.length === 1) {
      started.resolve();
      await firstStopped.promise;
    }
    return { v: 1, automationRequestId: input.automationRequestId, status: 'succeeded', durationMs: 1,
      adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
      navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0 } as const;
  };
  const run = await startRunForOmissionRepair(omissionDefinition([source, target]), {
    sessionInput: sessionInputBoundary({ source: { kind: 'final_text', text: JSON.stringify({ locator: 'text=From session' }) } }),
    action: {
      executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
      observeRun: async () => { throw new Error('Browser Action cannot open a Run'); },
    },
  }, undefined, operation => {
    if (operation.operation === 'invocations.admit' && Array.isArray(operation.invocations) && operation.invocations.some(row => row.replaces)) {
      lifetime.abort(new WorkflowRuntimeInterruption());
    }
  });
  const running = run.coordinate(0, lifetime.signal);
  void running.then(() => started.reject(new Error('Action did not start')), started.reject);
  try {
    await started.promise;
    expect(dispatched).toEqual([expect.objectContaining({ payload: { locator: 'text=From session' } })]);
    await expect(run.edit(0, omissionDefinition([source])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    expect(run.storage.rows().find(({ index }) => index.attempt === '1')?.index.lifecycle).toBe('pending');
    await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
      expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
    await expect(run.coordinate(1)).resolves.toMatchObject({ state: 'succeeded' });
    expect(dispatched).toHaveLength(2);
    expect(dispatched[1]).toEqual(dispatched[0]);
    expect(run.storage.rows().find(({ index }) => index.attempt === '1')?.index.lifecycle).toBe('completed');
  } finally { firstStopped.resolve(); }
});

it.each(['queued workflow', 'reclaimed queued workflow', 'queued agent', 'reclaimed queued agent', 'wait count', 'queued workflow after insertion'] as const)(
  'honors structural omission at the capacity frontier: %s', async mode => {
    const wait = mode === 'wait count';
    const reclaim = mode.startsWith('reclaimed');
    const agent = mode.endsWith('agent');
    const dispatched = agent ? 'omit' : 'child';
    const inserted = mode === 'queued workflow after insertion';
    const sourcesStarted = Promise.withResolvers<void>();
    const letSourcesFinish = Promise.withResolvers<void>();
    const source = step('source', { input: [{ kind: 'item', field: 'value' }] });
    const result = { kind: 'result', producer: { blockId: 'source', scope: { kind: 'current' } }, path: [] } as const;
    const target: WorkflowDefinitionV1['blocks'][number] = wait
      ? { kind: 'wait', id: 'omit', document: { text: 'Ask', references: [], attachments: [] }, result: { kind: 'text' } }
      : agent ? step('omit', { oneAtATime: true, input: [result] })
      : { kind: 'workflow', id: 'omit', oneAtATime: true, workflowRef: 'builtin:child', input: { prepared: result } };
    const loop = { kind: 'loop', id: 'pieces', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
      items: { kind: 'literal', value: ['first', 'second', 'third', 'fourth'] } }, body: [source, target] } satisfies WorkflowDefinitionV1['blocks'][number];
    const held = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const lifetime = new AbortController();
    let hold = true;
    const boundary = sessionInputBoundary({ source: { kind: 'final_text', text: 'Prepared by real Session' } }, { onObserve: async (id, signal) => {
      if (inserted && id === 'source') {
        sourcesStarted.resolve();
        await letSourcesFinish.promise;
        return;
      }
      if (!hold || id !== (wait ? 'source' : dispatched)) return;
      if (!wait) hold = false;
      held.resolve();
      if (reclaim) {
        const abandoned = Promise.withResolvers<void>();
        const stop = () => abandoned.reject(signal?.reason);
        signal?.throwIfAborted();
        signal?.addEventListener('abort', stop, { once: true });
        try { await Promise.race([gate.promise, abandoned.promise]); }
        finally { signal?.removeEventListener('abort', stop); }
      } else await gate.promise;
    } });
    const child = { ...omissionDefinition([step('child', { input: [{ kind: 'input', name: 'prepared' }] })]),
      inputs: [{ name: 'prepared', valueType: 'string', required: true }] } satisfies WorkflowDefinitionV1;
    const run = await startRunForOmissionRepair(omissionDefinition([loop]), { sessionInput: boundary },
      async () => ({ definition: child }));
    const rows = () => run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === 'omit');
    const running = run.coordinate(0, reclaim ? lifetime.signal : undefined);
    void running.then(() => held.reject(new Error('No held turn')), error => {
      held.reject(error);
      if (inserted) sourcesStarted.reject(error);
    });
    const question = { kind: 'wait', id: 'later-review', runWhen: 'failure',
      document: { text: 'Review if the child fails', references: [], attachments: [] },
    } satisfies WorkflowDefinitionV1['blocks'][number];
    try {
      if (inserted) {
        await sourcesStarted.promise;
        await expect(run.edit(0, omissionDefinition([{ ...loop, body: [source, target, question] }])))
          .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
        letSourcesFinish.resolve();
      }
      await held.promise;
      if (!wait) {
        await vi.waitFor(() => expect(rows().filter(({ index }) => index.lifecycle === 'waiting_for_capacity')).toHaveLength(3));
        expect(boundary.enqueue.mock.calls.find(([request]) => leafLabel(request.text) === dispatched)?.[0].text)
          .toContain('Prepared by real Session');
      }
      await expect(run.edit(inserted ? 1 : 0, omissionDefinition([{ ...loop, body: inserted ? [source, question] : [source] }])))
        .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: inserted ? 2 : 1 } });
      await expect.soft(run.read()).resolves.toMatchObject({ ok: true,
        result: { editor: { omittedSteps: [{ blockId: 'omit', remainingPieces: wait ? 4 : 3 }] } } });
      if (reclaim) {
        lifetime.abort(new WorkflowRuntimeInterruption());
        await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
          expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
      }
    } finally { hold = false; gate.resolve(); letSourcesFinish.resolve(); }
    await expect(reclaim ? run.coordinate(1) : running).resolves.toMatchObject({ state: 'succeeded' });
    expect(rows().map(({ index }) => index.lifecycle).sort()).toEqual(wait ? [] : ['completed', 'skipped', 'skipped', 'skipped']);
    expect(boundary.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === dispatched)).toHaveLength(wait ? 0 : 1);
  });

it.each(['retry', 'reclaim'] as const)('settles a started Code step after omission: %s', async mode => {
  const code = {
    kind: 'code', id: 'omit-code', input: [], timeoutMs: 3_000, retry: { maxAttempts: 2, allowSideEffects: true },
    code: `
      const { existsSync, writeFileSync } = await import('node:fs');
      if (existsSync('started')) return { retried: true };
      writeFileSync('started', 'first attempt');
      const { setTimeout } = await import('node:timers/promises');
      await setTimeout(60000);
    `,
  } satisfies WorkflowDefinitionV1['blocks'][number];
  const next = step('after-code');
  const lifetime = new AbortController();
  const run = await startRunForOmissionRepair(omissionDefinition([code, next]), { sessionInput: sessionInputBoundary(), action: {
    executor: createActionExecutor(createUnavailableActionTransportDeps()),
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true,
      serverId: 'server-1', runtimeAccountId: accountId }),
    observeRun: async () => { throw new Error('Code must not start a detached Run'); },
  } });
  const running = run.coordinate(0, lifetime.signal);
  void running.catch(() => undefined);
  try {
    await vi.waitFor(() => {
      const row = rowFor(run.storage, code.id);
      expect(row).toMatchObject({ lifecycle: 'running' });
    });
    await expect(run.edit(0, omissionDefinition([next])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    if (mode === 'reclaim') {
      lifetime.abort(new WorkflowRuntimeInterruption());
      await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
        expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
      await expect(run.coordinate(1)).resolves.toMatchObject({ state: 'outcome_uncertain' });
      expect(rowFor(run.storage, code.id)).toMatchObject({ lifecycle: 'outcome_uncertain' });
      expect(rowFor(run.storage, next.id)).toBeUndefined();
    } else {
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
      const attempts = run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === code.id);
      expect(attempts.map(({ index }) => openRowProgress(run.storage, index))).toMatchObject([
        { attempt: '0', reason: { code: 'code_step_timeout' } },
        { attempt: '1', result: { retried: true } },
      ]);
    }
  } finally {
    lifetime.abort(new WorkflowRuntimeInterruption());
    await running.catch(() => undefined);
  }
});

it.each(['reclaimed cleanup', 'queued failure handler', 'next failure handler'] as const)(
  'preserves a predecessor failure after omitting its handler: %s', async mode => {
    const reclaim = mode === 'reclaimed cleanup';
    const anotherHandler = mode === 'next failure handler';
    const source = step('source', { input: [{ kind: 'item', field: 'value' }] });
    const queued = { kind: 'workflow', id: 'omit', oneAtATime: true, workflowRef: 'builtin:child', input: {},
      runWhen: reclaim ? 'always' : 'failure' } satisfies WorkflowDefinitionV1['blocks'][number];
    const next = step('after', { runWhen: anotherHandler ? 'failure' : 'success', input: [{ kind: 'item', field: 'value' }] });
    const loop = { kind: 'loop', id: 'pieces', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
      items: { kind: 'literal', value: ['first', 'second'] } }, body: [source, queued, next] } satisfies WorkflowDefinitionV1['blocks'][number];
    const held = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const lifetime = new AbortController();
    let first = true;
    const boundary = sessionInputBoundary({ 'source-first-failed': 'failed', 'source-second-failed': 'failed' }, { onObserve: async (id, signal) => {
      if (id === 'source-second-failed') await held.promise;
      if (id !== 'cleanup-child' || !first) return;
      first = false;
      held.resolve();
      const abandoned = Promise.withResolvers<void>();
      const stop = () => abandoned.reject(signal?.reason);
      signal?.throwIfAborted();
      signal?.addEventListener('abort', stop, { once: true });
      try { await Promise.race([gate.promise, abandoned.promise]); }
      finally { signal?.removeEventListener('abort', stop); }
    } });
    boundary.enqueue.mockImplementation(async request => {
      const label = leafLabel(request.text);
      const localId = label !== 'source' ? label : request.text.includes('second') ? 'source-second-failed'
        : reclaim ? label : 'source-first-failed';
      return { status: 'accepted', localId };
    });
    const run = await startRunForOmissionRepair(omissionDefinition([loop]), { sessionInput: boundary },
      async () => ({ definition: omissionDefinition([step('cleanup-child')]) }));
    const running = run.coordinate(0, lifetime.signal);
    void running.then(() => held.reject(new Error('No held failure handler')), held.reject);
    try {
      await held.promise;
      await vi.waitFor(() => expect(run.storage.rows().filter(({ index }) => index.lifecycle === 'waiting_for_capacity'
        && openRowProgress(run.storage, index).invocationPath.blockId === 'omit')).toHaveLength(1));
      await expect(run.edit(0, omissionDefinition([{ ...loop, body: [source, next] }])))
        .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
      if (reclaim) {
        lifetime.abort(new WorkflowRuntimeInterruption());
        await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
          expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
      }
    } finally { gate.resolve(); }
    await (reclaim ? run.coordinate(1) : running);
    const after = boundary.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === 'after'
      && request.text.includes('second'));
    expect(after).toHaveLength(anotherHandler ? 1 : 0);
  });

it('refuses to remove an evaluator loop through a Workflow omission', async () => {
  const loop = { kind: 'loop', id: 'judged', repetition: { kind: 'evaluate', maxIterations: 3, history: 'all',
    evaluator: step('judge', { result: { kind: 'decision', decisions: ['continue', 'stop'] } }),
  }, body: [step('source')] } satisfies WorkflowDefinitionV1['blocks'][number];
  const held = holdOmissionTurn('source', { judge: { kind: 'final_text', text: JSON.stringify('stop') } });
  const finish = step('after-loop');
  const run = await startRunForOmissionRepair(omissionDefinition([loop, finish]), { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.catch(held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([finish]))).resolves.toMatchObject({ ok: true, result: { kind: 'unsupported_change' } });
  } finally { held.release.resolve(); }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(rowFor(run.storage, 'judge')?.lifecycle).toBe('completed');
});

it('records accepted Workflow cleanup slots across omissions in different lists', async () => {
  const source = step('source');
  const first = { ...omissionDefinition([source, step('omit')]), alwaysAtEnd: [step('keep-cleanup'), step('omit-cleanup')] };
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: 'Inputs produced by Session' } });
  const run = await startRunForOmissionRepair(first, { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.catch(held.started.reject);
  try {
    await held.started.promise;
    const next = { ...first, blocks: [source] };
    await expect(run.edit(0, next)).resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    await expect(run.edit(1, { ...next, alwaysAtEnd: [first.alwaysAtEnd[0]!] }))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
    const selector = { recordId: workflowRunRevisionRecordIdV1(run.runId, accountId, 'omission-repair-1') };
    const retained = await run.storage.execute({ operation: 'run-revisions.read', runId: run.runId, selector });
    const opened = openWorkflowRunRevisionRecordV1({ mode: 'plain', accountId, runId: run.runId, selector,
      revisionRecord: (retained as { revisionRecord?: unknown }).revisionRecord });
    expect(opened).toMatchObject({ kind: 'available', content: { structure: [{
      members: [{ blockId: 'keep-cleanup', slot: 2 }], omitted: [{ blockId: 'omit-cleanup', slot: 3 }],
    }] } });
  } finally { held.release.resolve(); }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(openRowProgress(run.storage, rowFor(run.storage, 'source')!).result).toBe('Inputs produced by Session');
  await expect(run.owner.execute({ actionId: 'workflow.run.get', input: { runId: run.runId }, context: run.context }))
    .resolves.not.toHaveProperty('revisedDefinition');
});

it.each(['settings', 'omission', 'insertion'] as const)(
  'changes only unadmitted Workflow steps and keeps the accepted edit across reclaim and retry: %s', async (editKind) => {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const requesterId = 'guest-account';
  const credentials: StoredCredentials = { token: 'guest-token', encryption: null };
  const machineAdmission = { actorAccountId: requesterId, custodianAccountId: accountId, machineId,
    installationId: 'fixture-installation', role: 'use' as const, encryptionMode: 'plain' as const };
  const pieces = ['done-piece', 'held-piece', 'next-piece', 'late-piece'] as const;
  const approachResult = { kind: 'result', producer: { blockId: 'approach', scope: { kind: 'current' } }, path: [] } satisfies WorkflowStep['input'][number];
  const definitionAt = (instructions: string): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'loop', id: 'batch', repetition: {
      kind: 'items', execution: 'parallel', failurePolicy: 'fail_stop',
      items: { kind: 'literal', value: [...pieces] },
    }, body: [
      step('approach', { input: [{ kind: 'item', field: 'value' }] }),
      step('target', { input: editKind === 'settings' ? [{ kind: 'item', field: 'value' }]
        : [{ kind: 'item', field: 'value' }, approachResult],
        document: { text: instructions, references: [], attachments: [] } }),
      ...(editKind === 'insertion' ? [step('finish', { input: [{ kind: 'item', field: 'value' }] })] : []),
    ] }],
  });
  const definition = definitionAt('Initial');
  const starterId = editKind === 'insertion' ? 'workflow-starter-account' : requesterId;
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, accountId: requesterId,
    authenticatedStarterV1: { requestRef: 'batch-start', requester: { serverId: 'server-1', accountId: starterId } } });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId: requesterId, state: 'claimed',
    origin: { kind: 'direct' }, acceptedEnvelope });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const editorStorage = { ...storage, execute: async (operation: Parameters<typeof storage.execute>[0]) => {
    if (operation.operation !== 'run-revisions.submit') return await storage.execute(operation);
    const request = WorkflowRunRevisionSubmissionV1Schema.parse({ runId: operation.runId,
      requestId: operation.requestId, revisionRecord: operation.revisionRecord });
    if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
    return await submitRevision({ ...request, editedAtMs: 42, editorAccountId: requesterId });
  } };
  const settledInputs = new Set<string>();
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => requesterId, storage: editorStorage, definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    // The test Session host exposes whether the admitted turn has ended and
    // supports another turn. The Run Action still decides retry eligibility.
    observeRecovery: async ({ progress }) => {
      const delivery = progress.execution;
      if (delivery?.kind === 'session' && settledInputs.has(delivery.localInputId)) {
        return { activity: 'not_active', canReattach: true, canContinueConversation: true };
      }
      return { activity: 'unknown', canReattach: false, canContinueConversation: false };
    },
  });
  const context = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    workflowAction: createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: async () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner,
    }),
  });
  const target = (piece: typeof pieces[number]) => storage.rows().findLast(({ index }) => {
    const { invocationPath } = openRowProgress(storage, index);
    const scope = invocationPath.scope[0];
    return invocationPath.blockId === 'target' && scope?.kind === 'iteration' && scope.index === pieces.indexOf(piece);
  })?.index;
  const gate = () => Promise.withResolvers<void>();
  const waiting = new Map([
    ['Initial:held-piece', gate()], ['approach:next-piece', gate()], ['approach:late-piece', gate()],
    ['Changed:next-piece', gate()],
  ]);
  const observations = new Set<string>();
  const shipments: { id: string; text: string }[] = [];
  const failMiddle = gate();
  const boundary = (phase: 'initial' | 'reclaim' | 'retry') => {
    const input = sessionInputBoundary(phase === 'reclaim' ? { 'Changed:next-piece': 'failed' } : {}, {
      onObserve: async (id, signal) => {
        observations.add(id);
        const pending = phase === 'initial' ? waiting.get(id)
          : phase === 'reclaim' && id === 'Changed:next-piece' ? failMiddle : undefined;
        if (!pending) {
          settledInputs.add(id);
          return;
        }
        const onAbort = () => interrupted.reject(signal?.reason);
        const interrupted = Promise.withResolvers<void>();
        signal?.throwIfAborted();
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          await Promise.race([pending.promise, interrupted.promise]);
          settledInputs.add(id);
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      },
    });
    input.enqueue.mockImplementation(async ({ text }) => {
      const piece = pieces.find(value => text.includes(value));
      if (!piece) throw new Error('Missing piece in Session input');
      const id = `${leafLabel(text)}:${piece}${phase === 'retry' ? ':retry' : ''}`;
      shipments.push({ id, text });
      return { status: 'accepted', localId: id };
    });
    return input;
  };
  let injectLostEditReply = false;
  let lostEditReply = false;
  let lostCheckpointRead = false;
  const coordinatorStorage = { ...storage, execute: async (...args: Parameters<typeof storage.execute>) => {
    if (lostEditReply && !lostCheckpointRead && args[0].operation === 'get') {
      lostCheckpointRead = true;
      throw new Error('transport disconnected while reading the retained edit');
    }
    const result = await storage.execute(...args);
    if (injectLostEditReply && !lostEditReply && args[0].operation === 'transition' && args[0].revisionRecord !== undefined) {
      lostEditReply = true;
      throw new Error('transport disconnected after retaining the edit');
    }
    return result;
  } };
  const coordinate = (attempt: number, sessionInput: ReturnType<typeof boundary>, signal?: AbortSignal) =>
    workflowDaemonProcess({ directory, storage: coordinatorStorage, accountId: requesterId, credentials, sessionInput })({
      runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: currentness,
      acceptedEnvelope, machineAdmission, signal, registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
  const lifetime = new AbortController();
  const first = coordinate(0, boundary('initial'), lifetime.signal);
  void first.catch(() => undefined);
  try {
    await vi.waitFor(() => {
      expect(target('done-piece')?.lifecycle).toBe('completed');
      expect(observations.has('Initial:held-piece')).toBe(true);
      expect(observations.has('approach:next-piece')).toBe(true);
      expect(observations.has('approach:late-piece')).toBe(true);
      expect(target('held-piece')).toBeDefined();
      expect(target('next-piece')).toBeUndefined();
      expect(target('late-piece')).toBeUndefined();
    });
    const admittedBeforeEdit = shipments.filter(({ id }) => id.startsWith('Initial:'));
    const admissionPayloadSizes = (row: WorkflowRunInvocationIndexV1, revision?: number) => {
      const admit = storage.calls.find(operation => operation.operation === 'invocations.admit'
        && Array.isArray(operation.invocations) && operation.invocations.some(invocation => invocation.id === row.id));
      if (!admit || !Array.isArray(admit.invocations)) throw new Error('Missing durable step admission');
      const invocation = admit.invocations.find(invocation => invocation.id === row.id);
      if (!invocation) throw new Error('Missing protected step input');
      const contentEnvelope = String(invocation.contentEnvelope);
      const progress = openWorkflowProgressSnapshotV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId: requesterId, runId,
          recordId: row.id, sequence: row.sequence, parentRecordId: row.parentRecordId,
          memberOrdinal: row.memberOrdinal, attempt: row.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
      });
      if (progress.kind !== 'available' || progress.content.input === undefined) {
        throw new Error('Expected the serialized admission of authored step input');
      }
      const checkpointEnvelope = String(admit.checkpointEnvelope);
      const checkpoint = openWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId: requesterId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(checkpointEnvelope),
      });
      if (checkpoint.kind !== 'available') throw new Error('Missing protected checkpoint');
      const definitionRevision = revision === undefined ? undefined : encodeWorkflowRunDefinitionRevisionV1(revision);
      expect(checkpoint.content.definitionRevision).toBe(definitionRevision);
      expect(progress.content.definitionRevision).toBe(definitionRevision);
      // The counters grow with each piece. Only edited pieces add the fixed-width revision member.
      const pinBytes = definitionRevision === undefined ? 0 : Buffer.byteLength(JSON.stringify({ definitionRevision })) - 1;
      return {
        checkpoint: Buffer.byteLength(checkpointEnvelope) - checkpoint.content.nextSequence.length - pinBytes,
        invocation: Buffer.byteLength(contentEnvelope) - row.sequence.length - pinBytes,
      };
    };
    const basePayloadSizes = admissionPayloadSizes(target('held-piece')!);
    const edit = (requestId: string, expectedRevision: number, editedDefinition: WorkflowDefinitionV1) =>
      executor.execute(ActionIdSchema.parse('workflow.run.update'), {
        runId, requestId, expectedRevision, definition: editedDefinition,
      }, context);
    if (editKind !== 'settings') {
      const completedTarget = openRowProgress(storage, target('done-piece')!);
      const producer = storage.rows().find(({ index }) => {
        const { invocationPath } = openRowProgress(storage, index);
        const scope = invocationPath.scope[0];
        return invocationPath.blockId === 'approach' && scope?.kind === 'iteration' && scope.index === 0;
      })?.index;
      expect(producer?.lifecycle).toBe('completed');
      expect(openRowProgress(storage, producer!).result).toBe('approach:done-piece');
      expect(completedTarget.input?.input).toEqual(['done-piece', 'approach:done-piece']);
      const [batch] = definition.blocks;
      if (batch?.kind !== 'loop') throw new Error('Expected the batch');
      const [approach, targetStep, ...tail] = batch.body;
      if (!approach || targetStep?.kind !== 'step') throw new Error('Expected the two original steps');
      if (editKind === 'insertion') {
        const question = { kind: 'wait', id: 'inserted-question', input: [approachResult],
          document: { text: 'Is this piece ready?', references: [], attachments: [] }, result: { kind: 'text' } } satisfies Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'wait' }>;
        const consumer: WorkflowStep = { ...targetStep, input: [...targetStep.input, { kind: 'result',
          producer: { blockId: question.id, scope: { kind: 'current' } }, path: [] }] };
        const revised: WorkflowDefinitionV1 = { ...definition, blocks: [{ ...batch, body: [approach, question, consumer, ...tail] }] };
        await expect(edit(editKind, 0, revised)).resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
        await expect(executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context))
          .resolves.toMatchObject({ ok: true, result: { editor: { kind: 'available', revision: 1,
            insertedSteps: [{ blockId: question.id, remainingPieces: 2 }],
          } } });
        const reclaim = async (attempt: number) => storage.execute({ operation: 'transition', runId, parentAttempt: attempt,
          expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
        lifetime.abort(new WorkflowRuntimeInterruption());
        await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await reclaim(1);
        waiting.get('approach:next-piece')!.resolve();
        waiting.get('approach:late-piece')!.resolve();
        const secondLifetime = new AbortController();
        const second = coordinate(1, boundary('initial'), secondLifetime.signal);
        void second.catch(() => undefined);
        const questionFor = (index: number) => storage.rows().findLast(({ index: row }) => {
          const { invocationPath } = openRowProgress(storage, row);
          const scope = invocationPath.scope[0];
          return invocationPath.blockId === question.id && scope?.kind === 'iteration' && scope.index === index;
        })?.index;
        await vi.waitFor(() => {
          expect(questionFor(2)?.lifecycle).toBe('waiting_for_review');
          expect(questionFor(3)?.lifecycle).toBe('waiting_for_review');
        });
        expect(questionFor(0)).toBeUndefined();
        expect(questionFor(1)).toBeUndefined();
        expect(questionFor(2)?.memberOrdinal).toBe(String(batch.body.length));
        expect(openRowProgress(storage, questionFor(2)!).input?.input).toEqual(['approach:next-piece']);
        secondLifetime.abort(new WorkflowRuntimeInterruption());
        await expect(second.then(result => result.state, error => {
          if (!(error instanceof WorkflowRuntimeInterruption)) throw error;
          return 'interrupted';
        })).resolves.toEqual(expect.stringMatching(/^(waiting_for_review|interrupted)$/));
        const otherDevice = createActionExecutor({
          ...createUnavailableActionTransportDeps(),
          workflowAction: createWorkflowActionExecutor({
            isWorkflowFeatureEnabled: async () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner,
          }),
        });
        const answer = (row: WorkflowRunInvocationIndexV1, value: string) =>
          otherDevice.execute(ActionIdSchema.parse('workflow.run.invocations.complete_review'), {
            runId, invocation: { recordId: row.id }, expectedContentRevision: row.contentRevision, mode: 'use_result', value,
          }, { ...context, surface: 'ui' });
        await expect(answer(questionFor(2)!, 'next-answer')).resolves.toMatchObject({ ok: true });
        await reclaim(2);
        const middleLifetime = new AbortController();
        const middleResult = gate();
        waiting.set('Initial:next-piece', middleResult);
        const middle = coordinate(2, boundary('initial'), middleLifetime.signal);
        void middle.catch(() => undefined);
        try {
          await vi.waitFor(() => expect(observations.has('Initial:next-piece')).toBe(true));
          expect(target('late-piece')).toBeUndefined();
          const secondQuestion = { ...question, id: 'second-question', input: [{
            kind: 'result', producer: { blockId: question.id, scope: { kind: 'current' } }, path: [],
          } satisfies WorkflowStep['input'][number]] };
          const secondEdit = await edit('insertion-second-edit', 1, {
            ...definition, blocks: [{ ...batch, body: [approach, question, consumer, secondQuestion, ...tail] }],
          });
          expect(secondEdit, JSON.stringify(secondEdit)).toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
          await expect(executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context))
            .resolves.toMatchObject({ ok: true, result: { editor: { kind: 'available', revision: 2,
              insertedSteps: expect.arrayContaining([{ blockId: secondQuestion.id, remainingPieces: 2 }]),
            } } });
          waiting.get('Initial:held-piece')!.resolve();
          middleResult.resolve();
          await expect(middle).resolves.toMatchObject({ state: 'waiting_for_review' });
        } finally {
          middleLifetime.abort(new WorkflowRuntimeInterruption());
          await middle.catch(error => {
            if (!(error instanceof WorkflowRuntimeInterruption)) throw error;
          });
        }
        await expect(answer(questionFor(3)!, 'late-answer')).resolves.toMatchObject({ ok: true });
        await reclaim(3);
        await expect(coordinate(3, boundary('reclaim'))).resolves.toMatchObject({ state: 'waiting_for_review' });
        const secondQuestions = storage.rows().filter(({ index }) => openRowProgress(storage, index).invocationPath.blockId === 'second-question');
        expect(secondQuestions.map(({ index }) => index.lifecycle)).toEqual(['waiting_for_review', 'waiting_for_review']);
        expect(secondQuestions.map(({ index }) => openRowProgress(storage, index).input?.input))
          .toEqual(expect.arrayContaining([['next-answer'], ['late-answer']]));
        for (const { index } of secondQuestions) {
          await expect(answer(index, 'accepted')).resolves.toMatchObject({ ok: true });
        }
        await reclaim(4);
        await expect(coordinate(4, boundary('reclaim'))).resolves.toMatchObject({ state: 'succeeded' });
        const heldTail = storage.rows().find(({ index }) => {
          const { invocationPath } = openRowProgress(storage, index);
          const iteration = invocationPath.scope[0];
          return invocationPath.blockId === 'finish' && iteration?.kind === 'iteration' && iteration.index === 1;
        })?.index;
        expect(heldTail?.lifecycle).toBe('completed');
        expect(openRowProgress(storage, heldTail!).definitionRevision).toBe(encodeWorkflowRunDefinitionRevisionV1(1));
        const nextAdmission = target('next-piece')!;
        const lateAdmission = target('late-piece')!;
        expect(openRowProgress(storage, nextAdmission).input?.input)
          .toEqual(['next-piece', 'approach:next-piece', 'next-answer']);
        expect(openRowProgress(storage, lateAdmission).input?.input)
          .toEqual(['late-piece', 'approach:late-piece', 'late-answer']);
        expect(admissionPayloadSizes(nextAdmission, 1).checkpoint).toBe(basePayloadSizes.checkpoint);
        expect(admissionPayloadSizes(lateAdmission, 2).checkpoint).toBe(basePayloadSizes.checkpoint);
        expect(shipments.filter(shipment => shipment.id === 'Initial:next-piece')).toHaveLength(1);
        expect(shipments.filter(shipment => shipment.id === 'Initial:late-piece')).toHaveLength(1);
        expect(storage.calls.filter(operation => operation.operation === 'transition' && operation.revisionRecord)).toHaveLength(2);
        expect(storage.acceptedEnvelope()).toBe(acceptedEnvelope);
        return;
      }
      await expect(edit('remove-needed-producer', 0, { ...definition, blocks: [{ ...batch, body: [targetStep] }] }))
        .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input',
          details: { issues: expect.arrayContaining([expect.objectContaining({ code: 'missing_reference' })]) } });
      const body = [approach];
      await expect(edit(editKind, 0, { ...definition, blocks: [{ ...batch, body }] })).resolves.toMatchObject({
        ok: true, result: { kind: 'accepted', revision: 1 },
      });
      await expect(executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context))
        .resolves.toMatchObject({ ok: true, result: { editor: { kind: 'available', revision: 1,
          omittedSteps: [{ blockId: 'target', remainingPieces: 2 }],
          definition: { blocks: [{ body: [expect.objectContaining({ id: 'approach' })] }] },
        }, definitionRevisionHistory: [{ revision: 1, blockIds: ['target'], omittedBlockIds: ['target'] }] } });
      expect(storage.calls.filter(operation => operation.operation === 'transition' && operation.revisionRecord)).toHaveLength(1);
      expect(storage.acceptedEnvelope()).toBe(acceptedEnvelope);
      lifetime.abort(new WorkflowRuntimeInterruption());
      await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      await storage.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: storage.run().revision,
        state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
      await expect(coordinate(1, boundary('reclaim'))).resolves.toMatchObject({ state: 'succeeded' });
      expect(target('held-piece')?.lifecycle).toBe('completed');
      expect(target('next-piece')).toBeUndefined();
      expect(target('late-piece')).toBeUndefined();
      expect(shipments.filter(({ id }) => id.startsWith('Initial:'))).toEqual(admittedBeforeEdit);
      return;
    }
    const beforeEdit = await executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context);
    const begunDefinition = definitionAt('Mixed change that must not take effect');
    const batch = begunDefinition.blocks[0];
    if (batch?.kind !== 'loop') throw new Error('Expected the batch');
    const approach = batch.body[0];
    if (approach?.kind !== 'step') throw new Error('Expected the approach step');
    const refused = await edit('begun-approach', 0, { ...begunDefinition,
      blocks: [{ ...batch, body: [{ ...approach, document: { text: "Reworded approach", references: [], attachments: [] } }, ...batch.body.slice(1)] }],
    });
    expect({ beforeEdit, refused }).toMatchObject({
      beforeEdit: { ok: true, result: { editor: { kind: 'available', steps: [
        { blockId: 'approach', remainingPieces: 0 },
        { blockId: 'target', remainingPieces: 2 },
      ] } } },
      refused: { ok: true, result: { kind: 'needs_new_start', blockId: 'approach' } },
    });
    injectLostEditReply = true;
    await edit('edit-first', 0, definitionAt('Changed'));
    expect(lostEditReply).toBe(true);
    expect(lostCheckpointRead).toBe(true);
    waiting.get('Initial:held-piece')!.resolve();
    waiting.get('approach:next-piece')!.resolve();
    await vi.waitFor(() => {
      expect(target('held-piece')?.lifecycle).toBe('completed');
      expect(observations.has('Changed:next-piece')).toBe(true);
    });
    await expect(edit('edit-first', 0, definitionAt('Changed'))).resolves.toMatchObject({
      ok: true, result: { kind: 'accepted', revision: 1 },
    });
    await expect(edit('stale-editor', 0, definitionAt('Updated'))).resolves.toMatchObject({
      ok: true, result: { kind: 'stale_revision', revision: 1 },
    });
    const afterEdit = definitionAt('Changed');
    await expect(edit('unsupported-handler-insertion', 1, { ...afterEdit, onRunFailure: [step('added')] })).resolves.toMatchObject({
      ok: true, result: { kind: 'unsupported_change' },
    });

    await expect(edit('edit-second', 1, definitionAt('Updated'))).resolves.toMatchObject({
      ok: true, result: { kind: 'accepted', revision: 2 },
    });
    expect(storage.acceptedEnvelope()).toBe(acceptedEnvelope);
    expect(target('late-piece')).toBeUndefined();
    await expect(executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context))
      .resolves.toMatchObject({ ok: true, result: { editor: { kind: 'available', revision: 2, steps: expect.arrayContaining([
        expect.objectContaining({ blockId: 'target', fields: expect.any(Array), remainingPieces: 1, lastEdit: expect.any(Object) }),
      ]) } } });

    lifetime.abort(new WorkflowRuntimeInterruption());
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    const claimAfterRestart = async (attempt: number) => await storage.execute({
      operation: 'transition', runId, parentAttempt: attempt, expectedRevision: storage.run().revision,
      state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()!,
    });
    await claimAfterRestart(1);
    const reclaim = coordinate(1, boundary('reclaim'));
    void reclaim.catch(() => undefined);
    try {
      await vi.waitFor(() => expect(target('late-piece')?.lifecycle).toBe('completed'));
      await expect(edit('opened-before-last-admission', 2, definitionAt('Too late'))).resolves.toMatchObject({
        ok: true, result: { kind: 'needs_new_start', blockId: 'target' },
      });
    } catch (error) {
      failMiddle.resolve();
      await reclaim.catch(() => undefined);
      throw error;
    }
    failMiddle.resolve();
    await expect(reclaim).resolves.toMatchObject({ state: 'interrupted' });
    expect(shipments.filter(({ id }) => id.startsWith('Initial:'))).toEqual(admittedBeforeEdit);
    expect(shipments.map(({ id }) => id)).toEqual(expect.arrayContaining([
      'Initial:done-piece', 'Initial:held-piece', 'Changed:next-piece', 'Updated:late-piece',
    ]));
    expect(new Set(shipments.map(({ id }) => id)).size).toBe(shipments.length);
    const prior = target('next-piece')!;
    expect(prior.lifecycle).toBe('failed');
    expect(admissionPayloadSizes(prior, 1)).toEqual(basePayloadSizes);
    expect(admissionPayloadSizes(target('late-piece')!, 2)).toEqual(basePayloadSizes);
    const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: prior.id }, context,
    }));
    const retry = details.invocation.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error('The middle piece must be retryable');
    await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
      runId, expectedRevision: storage.run().revision, invocation: { recordId: prior.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
    } })).resolves.toMatchObject({ disposition: 'accepted' });
    await claimAfterRestart(2);
    const sentBeforeRetry = [...shipments];
    vi.mocked(axios.get).mockImplementation(async (url) => {
      if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending`) {
        return { status: 200, data: { pending: [] } };
      }
      return readSessionReadiness(url);
    });
    vi.mocked(axios.post).mockImplementation(async (url, body) => {
      if (new URL(url, 'http://workflow-home.test').pathname
        === `/v2/sessions/${sessionId}/pending/${encodeURIComponent('Changed:next-piece')}/withdraw`) {
        expect(settledInputs.has('Changed:next-piece')).toBe(true);
        return { status: 200, data: { outcome: 'already_delivered' } };
      }
      return writeSessionReadiness(url, body);
    });
    await expect(coordinate(2, boundary('retry'))).resolves.toMatchObject({ state: 'succeeded' });
    expect(target('next-piece')).toMatchObject({ attempt: '1', lifecycle: 'completed' });
    expect(shipments.slice(sentBeforeRetry.length)).toEqual([{
      id: 'Changed:next-piece:retry',
      text: sentBeforeRetry.find(({ id }) => id === 'Changed:next-piece')!.text,
    }]);
  } finally {
    lifetime.abort(new WorkflowRuntimeInterruption());
    for (const pending of waiting.values()) pending.resolve();
    await first.catch(() => undefined);
  }
});

for (const { scenario, editorRequestedStart, inputError, conflictsAtSameRevision, lateFrontier, restart } of [
  { scenario: 'completion acknowledgement arrives after the next step edit', editorRequestedStart: false, inputError: false, conflictsAtSameRevision: false, lateFrontier: true },
  { scenario: 'completion acknowledgement arrives after the next step edit and then the daemon restarts', editorRequestedStart: false, inputError: false, conflictsAtSameRevision: false, lateFrontier: true, restart: true },
  { scenario: 'editor did not request the start', editorRequestedStart: false, inputError: false, conflictsAtSameRevision: false, lateFrontier: false },
  { scenario: 'editor requested the start', editorRequestedStart: true, inputError: false, conflictsAtSameRevision: false, lateFrontier: false },
  { scenario: 'edited step fails during input resolution', editorRequestedStart: false, inputError: true, conflictsAtSameRevision: false, lateFrontier: false },
  { scenario: 'the Home refuses the edit without moving the parent revision', editorRequestedStart: false, inputError: false, conflictsAtSameRevision: true, lateFrontier: false },
]) {
  it(`preserves the admitted choices of an encrypted Run after an authenticated edit: ${scenario}`, async () => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const starterAccountId = 'starting-member';
    const editorAccountId = 'editing-member';
    const { encryption, prepare } = await createDirectRunKeyFixture('e2ee', 1, starterAccountId);
    const { runCrypto, keyCensus } = await prepare(runId, 11);
    if (runCrypto.mode !== 'e2ee') throw new Error('Expected the encrypted Run key');
    const definitionAt = (text: string, roleId?: string): WorkflowDefinitionV1 => ({
      version: 1, defaults: retainedConversationDefaults(),
      inputs: inputError ? [{ name: 'options', valueType: 'json', required: true }] : [],
      blocks: [step('wait'), step('next', { document: { text, references: [], attachments: [] },
        ...(inputError ? { input: [{ kind: 'input', name: 'options', path: ['missing'] }] } : {}),
        ...(roleId ? { execution: { roleId } } : {}) })],
    });
    const definition = definitionAt('Initial');
    const acceptedEnvelope = await sealDirectAccepted({
      runId, directory, definition, runCrypto, accountId: starterAccountId,
      ...(inputError ? { inputs: { options: { present: true } } } : {}),
      authenticatedStarterV1: { requestRef: 'original-start', requester: {
        serverId: 'server-1', accountId: editorRequestedStart ? editorAccountId : starterAccountId,
      } },
    });
    const storage = createWorkflowRunStorageTestkit({
      runId, machineId, accountId: starterAccountId, origin: { kind: 'direct' }, state: 'claimed', keyCensus, acceptedEnvelope,
    });
    const waiting = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const lifetime = new AbortController();
    const sessionInput = sessionInputBoundary({}, { onObserve: async (id) => {
      if (id !== 'wait') return;
      entered.resolve();
      await waiting.promise;
    } });
    let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
    const refusal = Object.assign(new Error('Home refused the retained transition'), { response: { data: { error: 'currentness_conflict' } } });
    let conflictPending = conflictsAtSameRevision;
    const frontierCommitted = Promise.withResolvers<void>();
    const acknowledgeFrontier = Promise.withResolvers<void>();
    const coordinatorStorage = { execute: async (...args: Parameters<typeof storage.execute>) => {
      if (conflictPending && args[0].operation === 'transition' && args[0].revisionRecord !== undefined) {
        conflictPending = false;
        throw refusal;
      }
      const result = await storage.execute(...args);
      if (lateFrontier && args[0].operation === 'invocations.fact' && args[0].frontier && args[0].lifecycle === 'completed') {
        frontierCommitted.resolve();
        await acknowledgeFrontier.promise;
      }
      return result;
    } };
    const running = workflowDaemonProcess({ directory, storage: coordinatorStorage, encryption, accountId: starterAccountId, sessionInput })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness,
      acceptedEnvelope, signal: lifetime.signal, registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
    void running.catch(entered.reject);
    const submit = async (
      requestId: string,
      expectedRevision: number,
      definition: WorkflowDefinitionV1,
      materializedLeaves: WorkflowRunEditedLeafV1[] = [],
    ) => {
      if (!submitRevision) throw new Error('Missing coordinator endpoint');
      const settings = readWorkflowRunStepSettingsV1(definition.blocks[1]!);
      if (!settings) throw new Error('Missing edited step');
      const recordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, requestId);
      const revision = expectedRevision + 1;
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
        ...runCrypto, randomBytes,
        binding: { v: 1, purpose: 'run_revision', accountId: starterAccountId, runId, recordId, revision },
        revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision, definition }),
          settings: [settings], materializedLeaves,
          attribution: { editorAccountId: 'spoofed-account', editedAtMs: 1 } },
      }));
      return await submitRevision({ runId, editedAtMs: 42, editorAccountId, requestId, revisionRecord: { id: recordId, revision, contentEnvelope } });
    };
    try {
      await entered.promise;
      if (lateFrontier) {
        waiting.resolve();
        await frontierCommitted.promise;
      }
      if (conflictsAtSameRevision) {
        const parentRevision = storage.run().revision;
        await expect(submit('editor-instructions', 0, definitionAt('Edited by another member')))
          .rejects.toMatchObject({ response: { data: { error: 'currentness_conflict' } } });
        expect(storage.run().revision).toBe(parentRevision);
        waiting.resolve();
        await expect(running).resolves.toMatchObject({ state: 'succeeded' });
        expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['wait', 'Initial']);
        return;
      } else {
        await expect(submit('editor-instructions', 0, definitionAt('Edited by another member')))
          .resolves.toEqual({ kind: 'accepted', revision: 1 });
        const recordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, 'editor-instructions');
        const record = await storage.execute({ operation: 'run-revisions.read', runId, selector: { recordId } });
        const retained = openWorkflowRunRevisionRecordV1({ ...runCrypto, accountId: starterAccountId, runId,
          selector: { recordId }, revisionRecord: (record as { revisionRecord?: unknown }).revisionRecord });
        expect(retained.kind === 'available' ? retained.content.attribution : undefined).toEqual({
          editorAccountId, editedAtMs: expect.any(Number),
        });
      }
      const checkpoint = storage.checkpointEnvelope();
      await expect(submit('editor-new-role', 1, definitionAt('Edited by another member', 'new-role')))
        .resolves.toEqual({ kind: 'needs_new_start' });
      await expect(submit('editor-new-profile', 1, definitionAt('Edited by another member'),
        [{ sourceKey: '$root', blockId: 'next', selection: { profileId: 'new-profile' } }]))
        .resolves.toEqual({ kind: 'needs_new_start' });
      expect(storage.checkpointEnvelope()).toBe(checkpoint);
      if (restart) lifetime.abort(new WorkflowRuntimeInterruption());
      acknowledgeFrontier.resolve();
      waiting.resolve();
      if (restart) {
        await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['wait']);
        await storage.execute({ operation: 'transition', runId, parentAttempt: 1,
          expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
        const resumed = workflowDaemonProcess({ directory, storage, encryption, accountId: starterAccountId, sessionInput });
        await expect(resumed({ runId, attempt: 1, expectedRevision: storage.run().revision,
          accountCurrentness: encryption.witness, acceptedEnvelope })).resolves.toMatchObject({ state: 'succeeded' });
        expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['wait', 'Edited by another member']);
      } else if (inputError) {
        await expect(running).resolves.toMatchObject({ state: 'failed', reason: 'missing_reference' });
        const failed = rowFor(storage, 'next', runCrypto);
        if (!failed) throw new Error('Missing failed step');
        expect(failed.lifecycle).toBe('failed');
        expect(openRowProgress(storage, failed, runCrypto)).toMatchObject({ definitionRevision: encodeWorkflowRunDefinitionRevisionV1(1) });
        expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['wait']);
      } else {
        await expect(running).resolves.toMatchObject({ state: 'succeeded' });
        expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['wait', 'Edited by another member']);
      }
    } finally {
      acknowledgeFrontier.resolve();
      lifetime.abort(new WorkflowRuntimeInterruption());
      waiting.resolve();
      await running.catch(() => undefined);
    }
  });
}

it('opens a 240-piece Workflow step from the retained frontier before and after the batch', async () => {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const definition: WorkflowDefinitionV1 = {
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('before'), { kind: 'loop', id: 'batch', repetition: {
      kind: 'count', count: { kind: 'literal', value: 240 },
    }, body: [step('piece')] }, step('after')],
  };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const before = Promise.withResolvers<void>();
  const after = Promise.withResolvers<void>();
  const beforeStarted = Promise.withResolvers<void>();
  const afterStarted = Promise.withResolvers<void>();
  let unreadableInvocation = false;
  const editorStorage = { ...storage, execute: async (...args: Parameters<typeof storage.execute>) => {
    const [operation] = args;
    const result = await storage.execute(...args);
    if (unreadableInvocation && operation.operation === 'invocations.current') {
      const current = result as { parentRevision: number; invocation: ReturnType<typeof storage.rows>[number] | null };
      if (current.invocation) {
        return { ...current, invocation: { ...current.invocation, contentEnvelope: acceptedEnvelope } };
      }
    }
    return result;
  } };
  const sessionInput = sessionInputBoundary({}, { onObserve: async id => {
    if (id === 'before') {
      beforeStarted.resolve();
      await before.promise;
    } else if (id === 'after') {
      afterStarted.resolve();
      await after.promise;
    }
  } });
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage: editorStorage, definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
  });
  const context = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const running = workflowDaemonProcess({ directory, storage, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope,
  });
  void running.then(() => {
    beforeStarted.reject(new Error('Run ended before the first gate'));
    afterStarted.reject(new Error('Run ended before the last gate'));
  }, error => { beforeStarted.reject(error); afterStarted.reject(error); });
  void afterStarted.promise.catch(() => undefined);
  const read = async (remainingPieces: number) => {
    const firstCall = storage.calls.length;
    const opened = await owner.execute({
      actionId: 'workflow.run.get', input: { runId, includeEditableSteps: true, includeUsage: false }, context,
    });
    expect.soft(opened).toMatchObject({ editor: { kind: 'available', steps: expect.arrayContaining([
      expect.objectContaining({ blockId: 'piece', remainingPieces }),
    ]) } });
    expect(storage.calls.slice(firstCall).filter(call => call.operation === 'invocations.list')).toEqual([]);
  };
  try {
    await beforeStarted.promise;
    await read(240);
    unreadableInvocation = true;
    const detail = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(await owner.execute({
      actionId: 'workflow.run.get', input: { runId, includeEditableSteps: true, includeUsage: false }, context,
    }));
    expect(detail).toMatchObject({ run: { id: runId }, editor: { kind: 'available', steps: [
      { blockId: 'before', remainingPieces: null, fields: expect.arrayContaining(['timeLimit', 'retryLimit']) },
      { blockId: 'piece', remainingPieces: null, fields: expect.arrayContaining(['timeLimit', 'retryLimit']) },
      { blockId: 'after', remainingPieces: null, fields: expect.arrayContaining(['timeLimit', 'retryLimit']) },
    ] } });
    unreadableInvocation = false;
    before.resolve();
    await afterStarted.promise;
    await read(0);
  } finally {
    before.resolve();
    after.resolve();
    await running;
  }
});

it.each([
  { scenario: 'lower the limit', initial: 2, edited: 1, nextTimeout: 1_000, attempts: 1, state: 'failed' },
  { scenario: 'raise the limit', initial: 1, edited: 2, nextTimeout: 1_000, attempts: 2, state: 'succeeded' },
  { scenario: 'shorten the retry deadline', initial: 1, edited: 2, nextTimeout: 25, attempts: 2, state: 'failed' },
] as const)('keeps the admitted browser target and uses the saved retry policy when people $scenario', async ({ initial, edited, nextTimeout, attempts, state }) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const input = {
    v: 1, automationRequestId: 'retry-check', browserSessionId: 'browser-session', viewId: 'view',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: runId },
    actionKind: 'waitFor', timeoutMs: 5_000, payload: { locator: 'text=Ready' },
  };
  const definitionAt = (maxAttempts: number, timeoutMs: number, locator = input.payload.locator): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'loop', id: 'checks', repetition: {
      kind: 'items', items: { kind: 'literal', value: ['first', 'second'] }, execution: 'sequential', failurePolicy: 'fail_stop',
    }, body: [{ kind: 'action', id: 'check', actionId: 'browser.automation.waitFor', timeoutMs,
      retry: { maxAttempts, allowSideEffects: true },
      input: Object.fromEntries(Object.entries({ ...input, payload: { locator } }).map(([key, value]) => [key, { kind: 'literal', value }])) }] }],
  });
  const definition = definitionAt(initial, 1_000);
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const firstStarted = Promise.withResolvers<void>();
  const firstStopped = Promise.withResolvers<void>();
  let first = true;
  const runtimeActionExecute = vi.fn(async ({ context }: Parameters<NonNullable<Parameters<typeof createActionExecutor>[0]['runtimeActionExecute']>>[0]) => {
    if (first) {
      first = false;
      firstStarted.resolve();
      // Let the Workflow deadline settle this attempt as a retryable failure.
      await firstStopped.promise;
    } else {
      const signal = context.signal;
      if (!signal) throw new Error('Missing retry deadline');
      await new Promise<void>(resolve => setTimeout(resolve, 150));
      signal.throwIfAborted();
    }
    return { v: 1, automationRequestId: input.automationRequestId, status: 'succeeded', durationMs: 1,
      adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
      navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0 };
  });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const running = workflowDaemonProcess({ directory, storage, action: {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
    observeRun: async () => { throw new Error('A browser wait does not launch a Run'); },
  } })({ runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
    acceptedEnvelope, registerRunRevisionSubmission: submit => { submitRevision = submit; } });
  void running.then(() => firstStarted.reject(new Error('Run ended before the first attempt started')), firstStarted.reject);
  try {
    await firstStarted.promise;
    if (!submitRevision) throw new Error('Missing coordinator endpoint');
    const revise = async (revised: WorkflowDefinitionV1, requestId: string) => {
      const before = definition.blocks[0];
      const after = revised.blocks[0];
      if (before?.kind !== 'loop' || after?.kind !== 'loop') throw new Error('Missing Action loop');
      const settings = readWorkflowRunStepSettingsV1(after.body[0]!, before.body[0]!);
      if (!settings) throw new Error('Missing updated Action settings');
      const recordId = workflowRunRevisionRecordIdV1(runId, accountId, requestId);
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
        mode: 'plain', randomBytes,
        binding: { v: 1, purpose: 'run_revision', accountId, runId, recordId, revision: 1 },
        revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision: 0, definition: revised }),
          settings: [settings], materializedLeaves: [] },
      }));
      return submitRevision!({ runId, editedAtMs: 42, editorAccountId: accountId, requestId,
        revisionRecord: { id: recordId, revision: 1, contentEnvelope } });
    };
    await expect(revise(definitionAt(edited, nextTimeout, 'text=Next'), 'change-browser-target'))
      .resolves.toEqual({ kind: 'needs_new_start' });
    await expect(revise(definitionAt(edited, nextTimeout), 'change-retry-policy'))
      .resolves.toEqual({ kind: 'accepted', revision: 1 });
    await expect.soft(running).resolves.toMatchObject({ state });
    expect(runtimeActionExecute.mock.calls).toHaveLength(attempts + (state === 'succeeded' ? 1 : 0));
    for (const [request] of runtimeActionExecute.mock.calls) {
      expect(request.input).toMatchObject({ payload: { locator: 'text=Ready' } });
    }
    const progress = storage.rows().map(({ index }) => openRowProgress(storage, index))
      .filter(row => row.invocationPath.blockId === 'check'
        && row.invocationPath.scope.some(segment => segment.kind === 'iteration' && segment.blockId === 'checks' && segment.index === 0));
    expect(progress.find(row => row.attempt === '0')?.reason?.code).toBe('code_step_timeout');
    if (attempts === 2) {
      expect(runtimeActionExecute.mock.calls[1]?.[0].input).toEqual(runtimeActionExecute.mock.calls[0]?.[0].input);
      if (state === 'failed') expect(progress.find(row => row.attempt === '1')?.reason?.code).toBe('code_step_timeout');
    }
  } finally {
    firstStopped.resolve();
    await running.catch(() => undefined);
  }
});

describe.each(['plain', 'e2ee'] as const)('composed occurrence-seeded workflow (%s)', (mode) => {
  it.each(['cut output', 'upstream Report', 'refused cut', 'changed input'] as const)('reports reuse for an admitted cut with an independent destination key (%s)', async (output) => {
    const sourceRunId = 'c0c01212-9bc5-4efe-a8ed-b8ff8a399914';
    const destinationRunId = 'd47661d6-e1fd-482b-8fa4-9da4683ef74a';
    const directory = await projectDirectory();
    const { encryption, prepare } = await createDirectRunKeyFixture(mode);
    const sourceDefinition: WorkflowDefinitionV1 = { version: 1,
      inputs: [{ name: 'topic', valueType: 'string', required: true }], defaults: retainedConversationDefaults(), blocks: [
      step('first', { input: [{ kind: 'input', name: 'topic' }] }), step('second'),
      step('third', { input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }] }),
    ], ...(output === 'upstream Report' ? { finalOutput: { kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] } } : {}) };
    const execute = async (id: string, definition: WorkflowDefinitionV1, byte: number, executionSeed?: WorkflowRunExecutionSeedV1,
      refusal?: 'workflow_seed_cut_invalid' | 'workflow_seed_input_changed') => {
      const { runCrypto, keyCensus } = await prepare(id, byte);
      const acceptedEnvelope = await sealDirectAccepted({ runId: id, definition, directory, runCrypto, executionSeed,
        inputs: { topic: refusal === 'workflow_seed_input_changed' ? 'changed' : 'original' } });
      const storage = createWorkflowRunStorageTestkit({ runId: id, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
      const sessionInput = sessionInputBoundary({ first: { kind: 'final_text', text: 'sealed source result' } });
      await expect(workflowDaemonProcess({ storage, sessionInput, directory, encryption })({ runId: id, attempt: 0,
        expectedRevision: 0, accountCurrentness: encryption.witness, acceptedEnvelope })).resolves.toMatchObject(refusal
        ? { state: 'failed', reason: refusal } : { state: 'succeeded' });
      return { storage, runCrypto, sessionInput };
    };
    const source = await execute(sourceRunId, sourceDefinition, 3);
    const facts = source.storage.rows().map(({ index }) => {
      const { invocationPath, blockKind, attempt, frame, container, result } = openRowProgress(source.storage, index, source.runCrypto);
      return { index, progress: { invocationPath, blockKind, attempt,
        ...(frame ? { frame } : {}), ...(container ? { container } : {}), ...(result !== undefined ? { result } : {}) } };
    });
    const cut = facts.find(row => row.progress.invocationPath.blockId === 'third')!;
    const priorCut = sourceDefinition.blocks[2] as WorkflowStep;
    const revised = { ...sourceDefinition, blocks: [...sourceDefinition.blocks.slice(0, 2),
      { ...priorCut, document: { ...priorCut.document, text: 'revised third' } }] };
    const refusal = output === 'refused cut' ? 'workflow_seed_cut_invalid'
      : output === 'changed input' ? 'workflow_seed_input_changed' : undefined;
    const targetDefinition = output === 'refused cut' ? { ...revised, defaults: { ...revised.defaults,
      conversation: { ...retainedConversationDefaults().conversation, sessionId: 'another-session' } } } : revised;
    const destination = await execute(destinationRunId, targetDefinition, 4, { kind: 'replay', fromOccurrencePath: cut.progress.invocationPath,
      source: { seededFromRunId: sourceRunId, sourceAttemptId: cut.index.id, definition: sourceDefinition, frozenChildren: {}, inputs: { topic: 'original' }, facts } }, refusal);
    if (refusal) {
      expect(destination.sessionInput.enqueue).not.toHaveBeenCalled();
      const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: destination.storage,
        definitions: unexpectedWorkflowDefinitions(), resolveEncryption: async () => encryption });
      const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
        definitions: unexpectedWorkflowDefinitions(), runs: owner });
      await expect(actions({ actionId: 'workflow.run.get', input: { runId: destinationRunId },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } }))
        .resolves.toMatchObject({ run: { state: 'failed', errorCode: refusal }, replay: { sourceRunId, reused: [] } });
      return;
    }
    expect(destination.sessionInput.enqueue).toHaveBeenCalledOnce();
    expect(destination.sessionInput.enqueue.mock.calls[0]?.[0]?.text).toContain('sealed source result');
    expect(rowFor(destination.storage, 'first', destination.runCrypto)).toBeUndefined();
    expect(rowFor(destination.storage, 'second', destination.runCrypto)).toBeUndefined();
    const target = rowFor(destination.storage, 'third', destination.runCrypto)!;
    expect(target.lifecycle).toBe('completed');
    if (mode === 'e2ee') expect(() => openRowProgress(destination.storage, target, source.runCrypto)).toThrow('contentInvalid');
    else expect([source.runCrypto, destination.runCrypto]).toEqual([{ mode: 'plain' }, { mode: 'plain' }]);
    if (output === 'upstream Report') {
      const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: destination.storage,
        definitions: { get: async () => { throw new Error('unexpected_definition_read'); } }, resolveEncryption: async () => encryption });
      const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
        definitions: unexpectedWorkflowDefinitions(), runs: owner });
      const result = await actions({ actionId: 'workflow.run.get', input: { runId: destinationRunId },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } });
      expect(result).toMatchObject({ result: 'sealed source result', finalOutputSource: { runId: sourceRunId,
        recordId: rowFor(source.storage, 'first', source.runCrypto)!.id } });
      expect(result).not.toHaveProperty('finalOutputInvocationId');
      expect(result).toMatchObject({ replay: { sourceRunId,
        reused: [{ blockId: 'first', scope: [] }, { blockId: 'second', scope: [] }] } });
      const history = await actions({ actionId: 'workflow.run.invocations.list',
        input: { runId: destinationRunId, includeContent: true },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } });
      for (const detail of history.invocationDetails ?? []) expect(detail.progress).not.toHaveProperty('replay');
      const sourceRoot = source.storage.rows().find(({ index }) => index.parentRecordId === null)!;
      expect(openRowProgress(source.storage, sourceRoot.index, source.runCrypto)).not.toHaveProperty('replay');
    }
  });
});

describe.each(['plain', 'e2ee'] as const)('composed exact result live/recovery parity (%s)', (mode) => {
  it.each<Readonly<{ name: string; contract: WorkflowStep['result']; observed: Extract<WaitForSessionInputReplyResult, { ok: true }>['result']; valid: boolean }>>([
    { name: 'explicit pass without text', contract: { kind: 'text' }, valid: true,
      observed: { kind: 'fulfilled', outcome: { kind: 'pass' } } },
    { name: 'missing text needs attention', contract: { kind: 'text' }, valid: false,
      observed: { kind: 'terminal_no_result', reason: 'missing_final_assistant_text', usage: { inputTokens: 8 } } },
    { name: 'typed terminal-no-result needs attention', contract: { kind: 'text' }, valid: false,
      observed: { kind: 'fulfilled', outcome: { kind: 'terminal_no_result' } } },
    { name: 'exact whitespace', contract: { kind: 'text' }, valid: true,
      observed: { kind: 'final_text', text: '  answer\n', usage: { inputTokens: 8 } } },
    { name: 'strict JSON', contract: { kind: 'json', schema: { type: 'object', required: ['answer'] } }, valid: true,
      observed: { kind: 'final_text', text: '{"answer":42}', usage: { inputTokens: 8 } } },
    { name: 'invalid JSON', contract: { kind: 'json', schema: {} }, valid: false,
      observed: { kind: 'final_text', text: 'not JSON', usage: { inputTokens: 8 } } },
    { name: 'missing required decision', contract: { kind: 'decision', decisions: ['continue', 'stop'] }, valid: false,
      observed: { kind: 'fulfilled', outcome: { kind: 'pass' } } },
    { name: 'provider rejection', contract: { kind: 'text' }, valid: false,
      observed: { kind: 'failed', message: 'Provider rejected the required step input', usage: { inputTokens: 8 } } },
    ...[1_900_000_000_000, null].map(resetAtMs => ({ name: `usage-limit reset ${resetAtMs}`, contract: { kind: 'text' }, valid: false,
      observed: { kind: 'failed', message: 'Usage limit reached', runtimeIssueV1: {
        v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 100,
        usageLimit: { v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
      } } } as const)),
  ])('$name commits the same exact fact before the successor can run', async ({ contract, observed, valid }) => {
    const runId = '89898989-8989-4989-8989-898989898989';
    const directory = await projectDirectory();
    const { encryption, prepare } = await createDirectRunKeyFixture(mode);
    const { runCrypto, keyCensus } = await prepare(runId, 3);
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('first', { result: contract }), step('successor', {
        input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }],
      })],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, runCrypto });
    const makeKit = () => createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
    const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness: encryption.witness, acceptedEnvelope };
    const ordinary = makeKit();
    const ordinaryBoundary = sessionInputBoundary({ first: observed });
    await expect(workflowDaemonProcess({ storage: ordinary, sessionInput: ordinaryBoundary, directory, encryption })(claim))
      .resolves.toMatchObject({ state: valid ? 'succeeded' : 'interrupted' });
    const ordinaryIndex = rowFor(ordinary, 'first', runCrypto)!;
    const ordinaryFact = openRowProgress(ordinary, ordinaryIndex, runCrypto);
    expect(ordinaryFact.replyOutcome).toEqual(observed.kind === 'fulfilled' ? observed.outcome : undefined);
    if (observed.kind === 'failed' && 'runtimeIssueV1' in observed) {
      expect(ordinaryIndex.lifecycle).toBe('needs_attention');
      expect(ordinaryFact.reason).toMatchObject({ code: 'usage_limit', runtimeIssueV1: observed.runtimeIssueV1 });
    } else {
      expect(ordinaryFact.reason ?? {}).not.toHaveProperty('runtimeIssueV1');
    }
    expect(Boolean(rowFor(ordinary, 'successor', runCrypto))).toBe(valid);

    const restarted = makeKit();
    const interruptedBoundary = sessionInputBoundary({}, {
      onObserve: async () => { throw new Error('simulated_daemon_loss_after_exact_enqueue'); },
    });
    await expect(workflowDaemonProcess({ storage: restarted, sessionInput: interruptedBoundary, directory, encryption })(claim))
      .rejects.toThrow('simulated_daemon_loss_after_exact_enqueue');
    const pendingIndex = rowFor(restarted, 'first', runCrypto)!;
    const pendingFact = openRowProgress(restarted, pendingIndex, runCrypto);
    expect(pendingIndex.lifecycle).toBe('running');
    expect(rowFor(restarted, 'successor', runCrypto)).toBeUndefined();

    const observer = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token', encryption: null }, machineId,
      observeSession: async (request) => {
        if (pendingFact.execution?.kind !== 'session') throw new Error('missing_exact_session_correspondence');
        expect(request).toMatchObject({ sessionId: pendingFact.execution.sessionId, localId: pendingFact.execution.localInputId });
        return { ok: true, sessionId, localId: request.localId, result: observed };
      },
      cancelSession: async () => { throw new Error('nonterminal_parent_must_not_cancel'); },
      actionExecutor: { execute: async () => { throw new Error('session_correspondence_must_not_use_native'); } },
    });
    await createWorkflowRunRecoveryReader({
      accountId, machineId,
      storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
        ? { candidates: [{ run: restarted.run(), parentAttempt: 0 }] } : restarted.execute(operation, options) },
      resolveAccountEncryption: async () => encryption, reconcileInvocation: observer,
    })('reconnect');
    const recoveredIndex = rowFor(restarted, 'first', runCrypto)!;
    const recoveredFact = openRowProgress(restarted, recoveredIndex, runCrypto);
    expect(recoveredIndex.id).toBe(pendingIndex.id);
    expect(recoveredIndex.lifecycle).toBe(ordinaryIndex.lifecycle);
    expect(recoveredFact.execution).toEqual(pendingFact.execution);
    expect({ result: recoveredFact.result, usage: recoveredFact.usage, reason: recoveredFact.reason, replyOutcome: recoveredFact.replyOutcome })
      .toEqual({ result: ordinaryFact.result, usage: ordinaryFact.usage, reason: ordinaryFact.reason, replyOutcome: ordinaryFact.replyOutcome });
    expect(rowFor(restarted, 'successor', runCrypto)).toBeUndefined();

    const replacementBoundary = sessionInputBoundary({ first: observed });
    await expect(workflowDaemonProcess({ storage: restarted, sessionInput: replacementBoundary, directory, encryption })({
      ...claim, expectedRevision: restarted.run().revision,
    })).resolves.toMatchObject({ state: valid ? 'succeeded' : 'interrupted' });
    expect(replacementBoundary.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(valid ? ['successor'] : []);
    expect(Boolean(rowFor(restarted, 'successor', runCrypto))).toBe(valid);
  });
});

const heldRoleCase = { engineKind: 'Role' as const, clearModel: false, donorHasModel: false, startedWithoutModel: false };
it.each([
  heldRoleCase,
  ...(['connected account', 'Team credential', 'Preset secret'] as const).flatMap(signIn =>
    [false, true].map(sameSignIn => ({ ...heldRoleCase, signIn, sameSignIn }))),
  ...(['Role', 'model'] as const).flatMap(engineKind =>
    [false, true].map(sameSignIn => ({
      ...heldRoleCase, engineKind, donorHasModel: true, signIn: 'Provider connection' as const, sameSignIn,
    }))),
  { engineKind: 'model' as const, clearModel: false, donorHasModel: true, startedWithoutModel: false },
  { engineKind: 'model' as const, clearModel: true, donorHasModel: true, startedWithoutModel: false },
  { engineKind: 'model' as const, clearModel: true, donorHasModel: false, startedWithoutModel: false },
  { engineKind: 'model' as const, clearModel: false, donorHasModel: true, startedWithoutModel: true },
])('lets another Run editor select a whole $engineKind held by a different step (clear model: $clearModel, donor model: $donorHasModel, started without model: $startedWithoutModel, sign-in: $signIn, same: $sameSignIn)', async scenario => {
  const { engineKind, clearModel, donorHasModel, startedWithoutModel } = scenario;
  const signIn = 'signIn' in scenario ? scenario.signIn : undefined;
  const sameSignIn = 'sameSignIn' in scenario && scenario.sameSignIn;
  const runId = randomUUID();
  const directory = await projectDirectory();
  const starterAccountId = 'starting-member';
  const editorAccountId = 'editing-member';
  const { encryption, prepare } = await createDirectRunKeyFixture('e2ee', 1, starterAccountId);
  const { runCrypto, keyCensus } = await prepare(runId, 11);
  if (runCrypto.mode !== 'e2ee') throw new Error('Expected the encrypted Run key');
  const roleId = 'run-reviewer';
  const roleInstruction = 'Check the held review criteria.';
  const providerConnectionId = signIn === 'Provider connection' ? 'review-provider' : null;
  const modelSelection = { v: 1 as const, updatedAt: 1, ref: {
    agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId, modelId: 'held-model',
  } };
  const useRole = engineKind === 'Role';
  const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'release-review',
    name: 'Release review', createdAt: 1, updatedAt: 1,
    envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }] });
  const signInSelection = {
    ...(signIn === 'connected account' ? { connectedServices: ConnectedServiceBindingsV2IngressSchema.parse({
      v: 2, bindingsByServiceId: {
        'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId: 'review-account' },
      },
    }) } : {}),
    ...(signIn === 'Team credential' ? { teamCredentialBindings: [{
      v: 1 as const, slot: { kind: 'connected_service_purpose' as const, purpose: {
        consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'repository_api',
      } }, resourceId: 'review-resource', expectedResourceRevision: 3, deliveryMode: 'direct' as const,
    }] } : {}),
    ...(signIn === 'Preset secret' ? { profileId: profile.id } : {}),
  };
  const donorEngine = useRole ? { roleId, ...signInSelection } : donorHasModel ? { modelSelection } : {};
  const startedEngine = (useRole && !providerConnectionId) || startedWithoutModel ? undefined
    : { modelSelection: { ...modelSelection, ref: { ...modelSelection.ref,
      providerConnectionId: sameSignIn ? providerConnectionId : null, modelId: 'model-to-remove' } } };
  const editorEngine = useRole ? { roleId } : clearModel || startedWithoutModel ? undefined
    : { modelSelection: { ...modelSelection, updatedAt: 2 } };
  const waitEngine = !useRole && donorHasModel && !providerConnectionId ? { execution: { modelSelection } } : undefined;
  // These cases exercise save without starting a Session or contacting a model Provider.
  const saveOnlyStep: Partial<WorkflowStep> = signIn === 'Preset secret' || providerConnectionId ? {
    onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: 1 }, right: { kind: 'literal', value: 2 } },
  } : {};
  const definition: WorkflowDefinitionV1 = {
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    roles: [{ roleId, name: 'Run reviewer', runsAs: { kind: 'session' },
      engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget),
        ...(providerConnectionId ? { modelId: modelSelection.ref.modelId, providerConnectionId } : {}) },
      instructions: roleInstructionsFromTextV1(roleInstruction) }],
    blocks: [
      step('wait', waitEngine),
      step('next', { ...saveOnlyStep, ...(signIn === 'Preset secret'
        ? { execution: { ...(sameSignIn ? signInSelection : {}), conversation: { kind: 'fresh' } } }
        : startedEngine ? { execution: startedEngine } : sameSignIn ? { execution: signInSelection } : {}) }),
      step('review', { ...saveOnlyStep, execution: signIn === 'Preset secret'
        ? { ...donorEngine, conversation: { kind: 'fresh' } } : donorEngine }),
    ],
  };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, runCrypto, accountId: starterAccountId,
    readLaunchProfile: async id => id === profile.id ? { ...profile, secretBindings: { TOKEN: 'review-secret' } } : null,
    authenticatedStarterV1: { requestRef: 'original-start', requester: { serverId: 'server-1', accountId: starterAccountId } } });
  const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...runCrypto,
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: starterAccountId, runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
  if (accepted.kind !== 'available') throw new Error('Missing accepted snapshot');
  const review = accepted.content.materializedLeaves.find(leaf => leaf.blockId === 'review');
  if (!review) throw new Error('Missing the donor step’s admitted choices');
  if (useRole) expect(review.role?.roleId).toBe(roleId);
  if (signIn) expect(review.selection).toMatchObject(signInSelection);
  if (providerConnectionId) {
    expect(review.selection.modelSelection?.ref).toMatchObject({ providerConnectionId });
    const next = accepted.content.materializedLeaves.find(leaf => leaf.blockId === 'next');
    expect(next?.selection.modelSelection?.ref).toMatchObject({
      providerConnectionId: sameSignIn ? providerConnectionId : null,
    });
  }
  if (signIn === 'Preset secret') expect(review.admittedPresetSecretBindingsV1?.bindings)
    .toMatchObject({ TOKEN: { ref: 'review-secret' } });
  if (!useRole) {
    if (donorHasModel) expect(review.selection.modelSelection?.ref).toMatchObject({ modelId: 'held-model' });
    else expect(review.selection.modelSelection).toBeUndefined();
  }
  const choice = { ...readWorkflowRunEditedLeafV1(review), blockId: 'next' };
  const revised = { ...definition, blocks: [definition.blocks[0]!, { ...step('next', { ...saveOnlyStep, ...(signIn === 'Preset secret'
      ? { execution: { ...editorEngine, conversation: { kind: 'fresh' } } }
      : editorEngine ? { execution: editorEngine } : {}) }),
    ...(startedWithoutModel ? { document: { text: 'Changed instructions only', references: [], attachments: [] } } : {}) }, definition.blocks[2]!] };
  const settings = readWorkflowRunStepSettingsV1(revised.blocks[1]!);
  if (!settings) throw new Error('Missing step settings');
  const storage = createWorkflowRunStorageTestkit({
    runId, machineId, accountId: starterAccountId, origin: { kind: 'direct' }, state: 'claimed', keyCensus, acceptedEnvelope,
  });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const sessionInput = sessionInputBoundary({}, { onObserve: async id => {
    if (id === 'wait') {
      entered.resolve();
      await resume.promise;
    }
  } });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const running = workflowDaemonProcess({ directory, storage, encryption, accountId: starterAccountId, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness,
    acceptedEnvelope, registerRunRevisionSubmission: submit => { submitRevision = submit; },
  });
  void running.catch(entered.reject);
  const submit = (requestId: string, leaf?: WorkflowRunEditedLeafV1) => {
    if (!submitRevision) throw new Error('Missing coordinator endpoint');
    const recordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, requestId);
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
      ...runCrypto, randomBytes,
      binding: { v: 1, purpose: 'run_revision', accountId: starterAccountId, runId, recordId, revision: 1 },
      revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision: 0, definition: revised }),
        settings: [settings], materializedLeaves: leaf ? [leaf] : [] },
    }));
    return submitRevision({ runId, editedAtMs: 42, editorAccountId, requestId, revisionRecord: { id: recordId, revision: 1, contentEnvelope } });
  };
  try {
    await entered.promise;
    await expect(submit('engine-with-new-profile', { ...choice, selection: { ...choice.selection, profileId: 'foreign-profile' } }))
      .resolves.toEqual({ kind: 'needs_new_start' });
    if (signIn && !sameSignIn) {
      const checkpoint = storage.checkpointEnvelope();
      await expect(submit('held-engine')).resolves.toEqual({ kind: 'needs_new_start' });
      expect(storage.checkpointEnvelope()).toBe(checkpoint);
    } else if (clearModel && donorHasModel) {
      await expect(submit('held-engine')).resolves.toEqual({ kind: 'needs_new_start' });
      const refused = await storage.execute({ operation: 'run-revisions.read', runId, selector: {
        recordId: workflowRunRevisionRecordIdV1(runId, editorAccountId, 'held-engine'),
      } });
      expect((refused as { revisionRecord?: unknown }).revisionRecord).toBeNull();
    } else {
      await expect(submit('held-engine')).resolves.toEqual({ kind: 'accepted', revision: 1 });
      if (clearModel || providerConnectionId) {
        const recordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, 'held-engine');
        const record = await storage.execute({ operation: 'run-revisions.read', runId, selector: { recordId } });
        const stored = openWorkflowRunRevisionRecordV1({ ...runCrypto, accountId: starterAccountId, runId,
          selector: { recordId }, revisionRecord: (record as { revisionRecord?: unknown }).revisionRecord });
        expect(stored.kind === 'available' ? stored.content.materializedLeaves : undefined).toEqual([choice]);
      }
    }
  } finally {
    resume.resolve();
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  }
  const enqueuedTexts = sessionInput.enqueue.mock.calls.map(([request]) => request.text);
  if (signIn === 'Preset secret' || providerConnectionId) {
    expect(enqueuedTexts).toEqual([expect.stringContaining('wait')]);
    return;
  }
  expect(enqueuedTexts).toHaveLength(3);
  expect(enqueuedTexts[0]).toContain('wait');
  expect(enqueuedTexts[2]).toContain('review');
  if (!startedWithoutModel) expect(enqueuedTexts[1]).toContain('next');
  if (useRole) {
    expect(sessionInput.enqueue.mock.calls[0]?.[0].text).not.toContain(roleInstruction);
    if (signIn && !sameSignIn) expect(sessionInput.enqueue.mock.calls[1]?.[0].text).not.toContain(roleInstruction);
    else expect(sessionInput.enqueue.mock.calls[1]?.[0].text).toContain(roleInstruction);
    expect(sessionInput.enqueue.mock.calls[2]?.[0].text).toContain(roleInstruction);
  }
  if (startedWithoutModel) expect(sessionInput.enqueue.mock.calls[1]?.[0].text).toContain('Changed instructions only');
});


it.each(['the starter token is withdrawn', 'the assistant that started it is gone', 'the editor loses access'] as const)(
  'starts the changed step from a saved answer after %s', async withdrawal => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const editorAccountId = withdrawal === 'the editor loses access' ? 'editing-member' : accountId;
    const starter = { requestRef: 'original-start', requester: { serverId: 'server-1', accountId } };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
      defaults: { ...retainedConversationDefaults(), permissionMode: 'read-only' }, blocks: [
      { kind: 'wait', id: 'question', document: { text: 'Which instructions?', references: [], attachments: [] },
        result: { kind: 'text' } },
      step('next'),
    ] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition,
      authenticatedStarterV1: starter,
      authorization: { admittedPermissionCeiling: 'read-only',
        principal: { kind: 'api', accountId, principalId: accountId, credentialId: 'original-credential' },
        ...(withdrawal !== 'the assistant that started it is gone' ? {} : { sourceAuthority: { mediatorPluginId: 'com.happier.assistant',
          sourceRef: 'message-1', sourceRevisionOrEpoch: '1', remoteApprovalMaxScope: 'request' as const } }) },
    });
    let starterTokenCurrent = true;
    const listAccountApiTokens = vi.fn(async () => ({ tokens: starterTokenCurrent ? [{
      tokenId: 'original-credential', label: { content: { t: 'plain' as const, v: 'Original' }, recipientEnvelope: null },
      displayPrefix: 'hap_v1_test', expiresAt: null, createdAt: '1999-01-01T00:00:00.000Z',
      lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
      parentTokenId: null, activeChildCount: 0, embedConfig: null, grant: API_TOKEN_FULL_GRANT_V1,
    }] : [] }));
    const checkAuthority = createWorkflowAcceptedAuthorizationCurrentness({ accountId, listAccountApiTokens,
      resolveCurrentPluginOccurrenceId: async () => 'installed-assistant', isMediatedSourceCurrent: async () => starterTokenCurrent });
    const storage = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, answeringAccountId: editorAccountId,
    });
    const sessionInput = sessionInputBoundary();
    const coordinate = (attempt: number) => workflowDaemonProcess({
      directory, storage, sessionInput, isAcceptedAuthorizationCurrent: checkAuthority,
    })({ runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope });
    await expect(coordinate(0)).resolves.toMatchObject({ state: 'waiting_for_review' });
    const question = rowFor(storage, 'question')!;
    const definitions = unexpectedWorkflowDefinitions();
    let editorAccess: 'edit' | 'view' = 'edit';
    const editorStorage = { execute: async (...args: Parameters<typeof storage.execute>) => {
      const result = await storage.execute(...args);
      if (editorAccountId !== accountId && args[0].operation === 'get'
        && result && typeof result === 'object' && 'keyCensus' in result) {
        return { ...result, keyCensus: { ...WorkflowRunRecipientCensusResponseV1Schema.parse(result.keyCensus), access: editorAccess } };
      }
      return result;
    } };
    // The App can't look up what a Run was started with; only a computer can.
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => editorAccountId, storage: editorStorage, definitions,
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    });
    const answer = { runId, invocation: { recordId: question.id }, expectedContentRevision: question.contentRevision,
      mode: 'use_result' as const, value: 'Continue' };
    const person = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    // Only the person who writes the answer: no token, Agent, approved Ask, document of an Agent, plugin page or Voice.
    for (const notHere of [{ ...person, authority: 'account_automation' }, { ...person, surface: 'agent', authority: 'account_automation' },
      { ...person, surface: 'voice' }, { ...person, actionCaller: { kind: 'session', sessionId } },
      { ...person, agentAuthoredContent: true }, { ...person, approvedActionReplay: { artifactId: 'approved-ask' } },
      { ...person, presentedActionControlRequestId: 'page-button' }] as const) {
      await expect(owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: answer, context: notHere }))
        .rejects.toMatchObject({ code: 'run_access_denied' });
    }
    const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true, definitions, runs: owner });
    const changed: WorkflowDefinitionV1 = { ...definition, blocks: [definition.blocks[0]!,
      step('next', { document: { text: 'Changed instructions', references: [], attachments: [] } })] };
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    await expect(actions({ actionId: 'workflow.run.invocations.complete_review',
      input: { runId, invocation: { recordId: question.id }, expectedContentRevision: question.contentRevision,
        mode: 'use_result', value: 'Continue', update: { requestId: 'change-in-answer', expectedRevision: 0, definition: changed } },
      context,
    })).resolves.toMatchObject({ disposition: 'completed', run: { state: 'queued' } });
    expect(openRowProgress(storage, rowFor(storage, 'question')!).result).toBe('Continue');
    expect(sessionInput.enqueue).not.toHaveBeenCalled();

    if (withdrawal === 'the editor loses access') {
      editorAccess = 'view';
      await expect(owner.execute({ actionId: 'workflow.run.update', context,
        input: { runId, requestId: 'another-change', expectedRevision: 0, definition: { ...definition, blocks: [
          definition.blocks[0]!, step('next', { document: { text: 'New instructions', references: [], attachments: [] } }),
        ] } },
      })).rejects.toMatchObject({ code: 'run_access_denied' });
    } else {
      starterTokenCurrent = false;
    }
    listAccountApiTokens.mockClear();
    await storage.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: storage.run().revision,
      state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
    await expect(coordinate(1)).resolves.toMatchObject({ state: 'succeeded' });
    expect(rowFor(storage, 'next')).toMatchObject({ lifecycle: 'completed' });
    expect.soft(openRowProgress(storage, rowFor(storage, 'question')!).reason).toBeUndefined();
    expect.soft(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['Changed instructions']);
    const [submitted] = sessionInput.enqueue.mock.calls[0] ?? [];
    expect(submitted).toMatchObject({ sessionId, permissionMode: 'read-only',
      actionRequestAttributionV1: { requester: starter.requester, requestRef: starter.requestRef } });
    if (withdrawal === 'the starter token is withdrawn') expect(listAccountApiTokens).not.toHaveBeenCalled();
  },
);

it('refuses another Run editor’s save after the Run source authority is withdrawn', async () => {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const editorAccountId = 'editing-member';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('wait'), step('next')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition,
    authorization: { ...authorization, principal: { kind: 'api', accountId, principalId: accountId, credentialId: 'original-credential' } },
  });
  const checkAuthority = createWorkflowAcceptedAuthorizationCurrentness({ accountId,
    listAccountApiTokens: async () => ({ tokens: [] }),
    resolveCurrentPluginOccurrenceId: async () => null,
    isMediatedSourceCurrent: async () => false,
  });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const sessionInput = sessionInputBoundary({}, { onObserve: async id => {
    if (id === 'wait') {
      entered.resolve();
      await resume.promise;
    }
  } });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const running = workflowDaemonProcess({ directory, storage, sessionInput, isAcceptedAuthorizationCurrent: checkAuthority })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
    acceptedEnvelope, registerRunRevisionSubmission: submit => { submitRevision = submit; },
  });
  void running.catch(entered.reject);
  try {
    await entered.promise;
    if (!submitRevision) throw new Error('Missing coordinator endpoint');
    const revised = { ...definition, blocks: [definition.blocks[0]!,
      step('next', { document: { text: 'Replacement instruction', references: [], attachments: [] } })] };
    const settings = readWorkflowRunStepSettingsV1(revised.blocks[1]!);
    if (!settings) throw new Error('Missing changed settings');
    const requestId = 'edit-after-withdrawal';
    const recordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, requestId);
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
      mode: 'plain', randomBytes,
      binding: { v: 1, purpose: 'run_revision', accountId, runId, recordId, revision: 1 },
      revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision: 0, definition: revised }),
        settings: [settings], materializedLeaves: [] },
    }));
    await expect(submitRevision({ runId, editedAtMs: 42, editorAccountId, requestId, revisionRecord: { id: recordId, revision: 1, contentEnvelope } }))
      .resolves.toEqual({ kind: 'run_access_denied', reason: 'credential_not_current' });
  } finally {
    resume.resolve();
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  }
  expect(sessionInput.enqueue.mock.calls[1]?.[0].text).toContain('next');
});

it.each(['settings edit', 'insertion'] as const)(
  'refuses to reuse a revised Run answer as the original or repeat the Run exactly after %s', async mode => {
  const directory = await projectDirectory();
  const sourceRunId = randomUUID();
  const sourceArtifactId = 'edited-step-source';
  const createStore = (runId: string) => createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const source = createStore(sourceRunId);
  const runs = new Map([[sourceRunId, source]]);
  const precedingResult = 'answer made by the preceding Agent';
  const revisedResult = 'answer made after editing';
  const first = step('first');
  const second = step('second', { input: [{ kind: 'input', name: 'seed' }] });
  const leftOut = step('left-out');
  const consumingSecond = { ...second, input: [
    ...second.input,
    { kind: 'result', producer: { blockId: first.id, scope: { kind: 'current' } }, path: [] },
  ] } satisfies typeof second;
  const inputs = { seed: 'the original Run input' };
  const definition: WorkflowDefinitionV1 = { version: 1,
    inputs: [{ name: 'seed', valueType: 'string', required: true }], defaults: retainedConversationDefaults(),
    blocks: [step('wait'), ...(mode === 'settings edit' ? [first, consumingSecond] : [leftOut, second])] };
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: async (operation, options) => {
      if (operation.operation === 'run-revisions.submit') {
        if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
        return await submitRevision({ ...WorkflowRunRevisionSubmissionV1Schema.parse({
          runId: operation.runId, requestId: operation.requestId, revisionRecord: operation.revisionRecord,
        }), editedAtMs: 42, editorAccountId: accountId });
      }
      const storage = runs.get(operation.runId);
      if (!storage) throw new Error('Unknown fixture Run');
      return await storage.execute(operation, options);
    } },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Edited answer' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const start = (input: unknown) => owner.execute({
    actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse(input), context,
  });
  const execute = (storage: WorkflowRunStorageTestkit, sessionInput: ReturnType<typeof sessionInputBoundary>) => {
    const { id, revision } = storage.run();
    return workflowDaemonProcess({ directory, storage, sessionInput })({ runId: id, attempt: 0,
      expectedRevision: revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
      registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
  };
  await start({ runId: sourceRunId, inputs, source: { kind: 'inline', sourceArtifactId, definition } });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const sessionInput = sessionInputBoundary({
    wait: { kind: 'final_text', text: precedingResult },
    'Revised first': { kind: 'final_text', text: revisedResult },
  }, { onObserve: async label => {
      if (label === 'wait') {
        entered.resolve();
        await resume.promise;
      }
    } });
  const running = execute(source, sessionInput);
  void running.catch(entered.reject);
  const withText = (text: string) => ({ text, references: [], attachments: [] });
  const revisedFirst = { ...first, document: withText('Revised first'),
    ...(mode === 'insertion' ? { input: [
      { kind: 'result', producer: { blockId: 'wait', scope: { kind: 'current' } }, path: [] },
    ] } : {}) } satisfies typeof first;
  try {
    await entered.promise;
    await expect(owner.execute({ actionId: 'workflow.run.update', context, input: { runId: sourceRunId,
      requestId: 'edit-before-first', expectedRevision: 0,
      definition: { ...definition, blocks: [definition.blocks[0]!, revisedFirst,
        mode === 'insertion' ? { ...consumingSecond, document: withText('Revised second') } : consumingSecond] },
    } })).resolves.toEqual({ kind: 'accepted', revision: 1 });
  } finally {
    resume.resolve();
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  }
  if (mode === 'insertion') expect(sessionInput.enqueue.mock.calls[1]?.[0].text).toContain(precedingResult);
  expect(sessionInput.enqueue.mock.calls[2]?.[0].text).toContain(revisedResult);
  const fromOccurrencePath = { blockId: 'second', scope: [] };
  const sourceAttemptId = rowFor(source, 'second')!.id;
  const partialReplayDefinition = { ...definition, blocks: [
    ...definition.blocks.slice(0, -1), { ...definition.blocks.at(-1)!, document: withText('Revised second') },
  ] };
  for (const inputSource of [
    { kind: 'inline', sourceArtifactId, definition: partialReplayDefinition, replay: {
      intent: 'from_occurrence', runId: sourceRunId, sourceAttemptId, fromOccurrencePath,
    } },
    { kind: 'inline', sourceArtifactId, definition, testStep: { fromOccurrencePath,
      seed: { seededFromRunId: sourceRunId, sourceAttemptId },
    } },
  ]) {
    const runId = randomUUID();
    const destination = createStore(runId);
    runs.set(runId, destination);
    if (mode === 'insertion') {
      await expect(start({ runId, source: inputSource })).rejects.toMatchObject({ code: 'workflow_seed_cut_invalid' });
      expect(destination.acceptedEnvelope()).toBeFalsy();
    } else {
      await start({ runId, source: inputSource });
      const destinationInput = sessionInputBoundary();
      await expect(execute(destination, destinationInput)).resolves.toMatchObject({
        state: 'failed', reason: 'workflow_seed_cut_invalid',
      });
      expect(destinationInput.enqueue).not.toHaveBeenCalled();
    }
  }
  await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId: sourceRunId, includeUsage: false }, context }))
    .resolves.toMatchObject({ acceptedContext: { repeatSettings: { repeatExactly: false, firstRevision: 0, lastRevision: 1 } } });
  const exactRunId = randomUUID();
  runs.set(exactRunId, createStore(exactRunId));
  await expect(start({ runId: exactRunId, source: { kind: 'inline', definition, replay: { runId: sourceRunId } } }))
    .rejects.toMatchObject({ code: 'ineligible_state' });
  if (mode === 'insertion') {
    for (const steps of ['first', 'last'] as const) {
      const runId = randomUUID();
      const destination = createStore(runId);
      runs.set(runId, destination);
      const request = WorkflowRunStartRequestV1Schema.parse({ runId,
        source: { kind: 'inline', definition, replay: { runId: sourceRunId, steps } } });
      const prepared = await prepareWorkflowReplaySourceV1({ runId: sourceRunId, targetMachineId: machineId,
        request, storage: source, encryption: { witness: { mode: 'plain' } } });
      expect(prepared?.selectedRepeat).toMatchObject({ inputs, source: { sourceArtifactId,
        definition: { blocks: (steps === 'first' ? ['wait', 'left-out', 'second'] : ['wait', 'first', 'second']).map(id => ({ id })) } } });
      await expect(start(request))
        .resolves.toMatchObject({ run: { id: runId }, admission: 'created' });
      await expect(start(request)).resolves.toMatchObject({ run: { id: runId }, admission: 'existing' });
      const newResult = 'answer produced only in the new Run';
      const repeatedInput = sessionInputBoundary({ wait: { kind: 'final_text', text: newResult } });
      await expect(execute(destination, repeatedInput)).resolves.toMatchObject({ state: 'succeeded' });
      const prompts = repeatedInput.enqueue.mock.calls.map(([request]) => request.text);
      expect(prompts.map(leafLabel)).toEqual(steps === 'first'
        ? ['wait', 'left-out', 'second'] : ['wait', 'Revised first', 'Revised second']);
      expect(prompts[2]).toContain(inputs.seed);
      if (steps === 'last') {
        expect(prompts[1]).toContain(newResult);
        expect(prompts[1]).not.toContain(precedingResult);
      }
    }
  }
});

it.each(['an uninstalled Agent', 'a new Provider sign-in', 'a new saved secret'] as const)(
  'refuses a Workflow step save that needs %s', async requirement => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const newAgent = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const installedAgent = buildBackendTargetKeyV2(agentTarget);
    const queued = step('next', { execution: { conversation: { kind: 'fresh' }, profileId: 'work' } });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('wait'), queued] };
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let editing = false;
    let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId,
      storage: { execute: async (operation, options) => {
        if (operation.operation !== 'run-revisions.submit') return await storage.execute(operation, options);
        if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
        return await submitRevision({ ...WorkflowRunRevisionSubmissionV1Schema.parse({
          runId: operation.runId, requestId: operation.requestId, revisionRecord: operation.revisionRecord,
        }), editedAtMs: 42, editorAccountId: accountId });
      } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      resolveMaterializationContext: async () => observeForRunStart({
        machineId, admitted: false, owner: async () => 'home_delegated',
        transport: { machineId, invoke: async () => { throw new Error('A refused save must finish without installing'); } },
        observe: async () => ({ readUnpreparedAgent: () => undefined, effects: {
          resolveTargetAvailability: async leaf => requirement === 'an uninstalled Agent' && leaf.selection.agentTarget
            && buildBackendTargetKeyV2(leaf.selection.agentTarget) === buildBackendTargetKeyV2(newAgent)
            ? { code: 'target_unavailable', reason: 'agent_not_installed', agentId: newAgent.identity.localId }
            : true,
          readLaunchProfile: async () => {
            const addsSecret = editing && requirement === 'a new saved secret';
            const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION,
              id: 'work', name: 'Work', createdAt: 1, updatedAt: 1,
              ...(addsSecret ? { envVarRequirements: [{ name: 'OPENAI_API_KEY', kind: 'secret', required: true }] } : {}),
            });
            return addsSecret ? { ...profile, secretBindings: { OPENAI_API_KEY: 'happier:shared-secret:v1:shared-1' } } : profile;
          },
        } }),
      }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
    await owner.execute({ actionId: 'workflow.run.start', context,
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition } }) });
    sessionReadiness.start = () => ({ type: 'success', sessionId: 'unchanged-next', sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
    } });
    const sessionInput = sessionInputBoundary({}, { onObserve: async label => {
      if (label === 'wait') {
        entered.resolve();
        await resume.promise;
      }
    } });
    const running = workflowDaemonProcess({ directory, storage, sessionInput })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
      acceptedEnvelope: storage.acceptedEnvelope()!, registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
    void running.catch(entered.reject);
    try {
      await entered.promise;
      editing = true;
      const engine = requirement === 'a new Provider sign-in'
        ? { modelSelection: { v: 1 as const, updatedAt: 1, ref: { agentTargetKey: installedAgent,
          providerConnectionId: 'new-provider-connection', modelId: 'work-model' } } }
        : { agentTarget: newAgent };
      await expect(owner.execute({ actionId: 'workflow.run.update', context, input: { runId,
        requestId: 'change-engine', expectedRevision: 0, definition: { ...definition,
          blocks: [definition.blocks[0]!, { ...queued, execution: { ...queued.execution, ...engine } }],
        },
      } })).resolves.toEqual({ kind: 'needs_new_start' });
    } finally {
      resume.resolve();
      await running;
    }
  },
);

it.each(['plain', 'e2ee'] as const)('stores an unedited Workflow without revision fields (%s)', async mode => {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const { encryption, prepare } = await createDirectRunKeyFixture(mode);
  const { runCrypto, keyCensus } = await prepare(runId, 17);
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('work')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, runCrypto });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
  const sessionInput = sessionInputBoundary({ work: { kind: 'final_text', text: 'Finished' } });
  await expect(workflowDaemonProcess({ directory, storage, encryption, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness, acceptedEnvelope,
  })).resolves.toMatchObject({ state: 'succeeded' });
  const checkpoint = openWorkflowCheckpointStoredEnvelopeV1({ ...runCrypto,
    binding: { v: 1, purpose: 'checkpoint', accountId, runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(storage.checkpointEnvelope()!),
  });
  if (checkpoint.kind !== 'available') throw new Error('Missing Run checkpoint');
  expect.soft(checkpoint.content).not.toHaveProperty('definitionRevision');
  const work = rowFor(storage, 'work', runCrypto);
  if (!work) throw new Error('Missing completed step');
  expect(openRowProgress(storage, work, runCrypto)).not.toHaveProperty('definitionRevision');
});

describe('a usage limit in a step', () => {
  const usageLimit = { kind: 'failed', message: 'Usage limit reached', runtimeIssueV1: {
    v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 100 } } as const;
  async function reachLimit(token: string) {
    const runId = '89898989-8989-4989-8989-898989898989';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('work'), step('successor')], alwaysAtEnd: [step('cleanup')] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary({ work: usageLimit });
    const result = await workflowDaemonProcess({ storage: kit, sessionInput, directory, credentials: { token, encryption: null } })({
      runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
    expect(openRowProgress(kit, rowFor(kit, 'work')!).reason).toMatchObject({ code: 'usage_limit', runtimeIssueV1: usageLimit.runtimeIssueV1 });
    return { kit, result, sent: () => sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)) };
  }

  it('leaves the Run waiting for the person on their own computer', async () => {
    const { kit, result, sent } = await reachLimit('token');
    expect(result).toMatchObject({ state: 'interrupted', reason: 'usage_limit' });
    expect(kit.run()).toMatchObject({ state: 'interrupted', workflowCustodyState: 'pending' });
    expect(sent()).toEqual(['work']);
  });

  it('ends the Run on a Restricted computer, which no Continue reaches, after the steps for the end', async () => {
    const { kit, result, sent } = await reachLimit(`e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'sign-in',
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
      restrictedMachine: { v: 1, homeId: 'home', machineId, installationId: 'installation' } })).toString('base64url')}.signature`);
    expect(result).toMatchObject({ state: 'failed', reason: 'usage_limit' });
    expect(kit.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'settled' });
    expect(rowFor(kit, 'work')?.lifecycle).toBe('failed');
    expect(sent()).toEqual(['work', 'cleanup']);
  });
});

describe('composed fresh-process reconstruction over durable rows', () => {
  it.each(['plain', 'e2ee'] as const)('continues the interrupted Group Always suffix and Run Always after stopping at a Wait (%s)', async mode => {
    const runId = 'c4545454-5454-4454-8454-545454545455';
    const directory = await projectDirectory();
    const { encryption, prepare } = await createDirectRunKeyFixture(mode);
    const { runCrypto, keyCensus } = await prepare(runId, 17);
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [{
      kind: 'group', id: 'group', body: [step('work')], always: [
        { kind: 'wait', id: 'held', document: { text: 'Hold cleanup', references: [], attachments: [] } },
        step('group-cleanup'),
      ],
    }], onRunFailure: [step('must-not-run')], alwaysAtEnd: [step('run-cleanup')] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, runCrypto });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus, hasCleanup: true });
    const restart = new AbortController();
    const sessionInput = sessionInputBoundary({ 'run-cleanup': 'failed' }, {
      onObserve: async label => {
        if (mode === 'e2ee' && label === 'run-cleanup' && !restart.signal.aborted) {
          restart.abort(new Error('daemon_restart'));
          restart.signal.throwIfAborted();
        }
      },
    });
    const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness: encryption.witness, acceptedEnvelope };
    const process = { storage: kit, sessionInput, directory, encryption };
    const invocation = (id: string) => rowFor(kit, id, runCrypto);
    await expect(workflowDaemonProcess(process)(claim)).resolves.toMatchObject({ state: 'waiting_for_review' });
    const held = invocation('held')!;
    expect(held.lifecycle).toBe('waiting_for_review');

    // Home closes the review leaf and requeues the stopped Run for cleanup.
    kit.requestControl('cancel_requested');
    await kit.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: kit.run().revision,
      state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
    const cleanupClaim = { ...claim, attempt: 1, expectedRevision: kit.run().revision };
    if (mode === 'e2ee') {
      await expect(workflowDaemonProcess(process)({ ...cleanupClaim, signal: restart.signal, storageSignal: restart.signal })).rejects.toThrow();
      expect(restart.signal.aborted).toBe(true);
      expect(invocation('group-cleanup')).toMatchObject({ lifecycle: 'completed' });
      expect(invocation('run-cleanup')).toMatchObject({ lifecycle: 'running' });
    }
    await workflowDaemonProcess(process)({ ...cleanupClaim, expectedRevision: kit.run().revision });

    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(['work', 'group-cleanup', 'run-cleanup']);
    expect(kit.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
    expect(kit.calls).toContainEqual(expect.objectContaining({ operation: 'transition', state: 'cancelled', errorCode: 'session_input_failed' }));
    expect(invocation('held')).toMatchObject({ id: held.id, lifecycle: 'cancelled' });
    expect(invocation('group-cleanup')).toMatchObject({ lifecycle: 'completed' });
    const failed = invocation('run-cleanup')!;
    expect(failed.lifecycle).toBe('failed');
    expect(openRowProgress(kit, failed, runCrypto)).toMatchObject({ reason: { code: 'session_input_failed' } });
  });

  it.each(['running', 'waiting_for_approval'] as const)('finishes Group and Run Always after Stop while a cleanup Agent input is %s', async lifecycle => {
    const runId = 'c4545454-5454-4454-8454-545454545456';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [{
      kind: 'group', id: 'group', body: [step('work')], always: [step('held'), step('group-cleanup')],
    }], onRunFailure: [step('must-not-run')], alwaysAtEnd: [step('run-cleanup')] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup: true });
    const sessionInput = sessionInputBoundary();
    const ordinaryReply = sessionInput.observe.getMockImplementation()!;
    const held = Promise.withResolvers<string>();
    const stop = new AbortController();
    const worker = new AbortController();
    const finishInput = new AbortController();
    onTestFinished(() => {
      worker.abort();
      finishInput.abort();
    });
    sessionInput.observe.mockImplementation(async request => {
      if (request.localId !== 'held') return await ordinaryReply(request);
      await request.onInputMaterialized?.(Date.now());
      if (lifecycle === 'waiting_for_approval') await request.onAttentionRequired?.('permission');
      held.resolve('held');
      try {
        request.signal?.throwIfAborted();
        if (!finishInput.signal.aborted) await once(finishInput.signal, 'abort', { signal: request.signal });
      } catch (error) {
        if (!request.signal?.aborted) throw error;
        return { ok: false, code: 'cancelled' };
      }
      return { ok: true, sessionId, localId: request.localId, result: { kind: 'final_text', text: 'Cleanup finished' } };
    });
    const running = workflowDaemonProcess({ storage: kit, sessionInput, directory })({ runId, attempt: 0,
      expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope, signal: stop.signal, storageSignal: worker.signal });
    expect(await Promise.race([held.promise, running])).toBe('held');
    expect(rowFor(kit, 'held')).toMatchObject({ lifecycle });

    await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
      .resolves.toMatchObject({ intent: 'cancel_requested' });
    stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    // The admitted cleanup input settles independently of the Workflow Stop.
    finishInput.abort();
    await expect(running).resolves.toMatchObject({ state: 'cancelled' });
    expect(kit.run()).toMatchObject({ state: 'cancelled' });
    expect(sessionInput.cancel).not.toHaveBeenCalled();
    expect(rowFor(kit, 'held')).toMatchObject({ lifecycle: 'completed' });
    expect(rowFor(kit, 'group-cleanup')).toMatchObject({ lifecycle: 'completed' });
    expect(rowFor(kit, 'run-cleanup')).toMatchObject({ lifecycle: 'completed' });
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(['work', 'held', 'group-cleanup', 'run-cleanup']);
  });

  it.each(['cancelled', 'completed', 'failed'] as const)('answers a hold, admits concurrent holds during confirmation, then Stops and settles running lanes (%s)', async terminal => {
    const runId = '91919191-9191-4191-8191-919191919191';
    const directory = await projectDirectory();
    const wait = (id: string) => ({ kind: 'wait' as const, id,
      document: { text: id, references: [], attachments: [] }, result: { kind: 'text' as const } });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [
      wait('scope'), { kind: 'parallel', id: 'lanes', maxConcurrent: 2, failurePolicy: 'collect_outcomes', branches: [
        { id: 'first', blocks: [wait('first-hold'), step('active')] },
        { id: 'second', blocks: [step('prelude'), wait('late-hold')] },
        { id: 'queued', blocks: [step('queued-must-not-admit')] },
      ] }, step('must-not-admit'),
    ] };
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }) });
    const sessionInput = sessionInputBoundary();
    const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
      acceptedEnvelope: kit.acceptedEnvelope()! };
    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })(claim))
      .resolves.toMatchObject({ state: 'waiting_for_review' });
    const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
      definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    });
    const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
      definitions: unexpectedWorkflowDefinitions(), runs: owner });
    const answer = async (id: string) => {
      const held = rowFor(kit, id)!;
      await actions({ actionId: 'workflow.run.invocations.complete_review', input: { runId,
        invocation: { recordId: held.id }, expectedContentRevision: held.contentRevision, mode: 'use_result', value: 'Accepted' },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } });
    };
    await answer('scope');
    await kit.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: kit.run().revision,
      state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
    const gate = () => {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });
      return { promise, resolve };
    };
    const preludeStarted = gate();
    const firstHoldEntered = gate();
    const releasePrelude = gate();
    const lateHoldEntered = gate();
    const confirmationStarted = gate();
    const releaseConfirmation = gate();
    const activeStarted = gate();
    const stopAccepted = gate();
    const physicallyStopped = gate();
    const controller = new AbortController();
    let refresh!: () => Promise<void>;
    let delayConfirmation = false;
    sessionInput.observe.mockImplementation(async request => {
      await request.onInputMaterialized?.(Date.now());
      if (request.localId === 'prelude') {
        preludeStarted.resolve(); await releasePrelude.promise;
        return { ok: true, sessionId, localId: request.localId, result: { kind: 'final_text', text: 'Ready' } };
      }
      activeStarted.resolve();
      if (request.signal) {
        await new Promise<void>(resolve => request.signal!.addEventListener('abort', () => resolve(), { once: true }));
        return { ok: false, code: 'cancelled' };
      }
      await physicallyStopped.promise;
      return { ok: true, sessionId, localId: request.localId, result: terminal === 'completed'
        ? { kind: 'final_text', text: 'Finished before stopping' }
        : terminal === 'failed' ? { kind: 'failed', message: 'Provider failed before stopping' }
          : { kind: 'cancelled', message: 'Provider stopped the turn' } };
    });
    sessionInput.cancel.mockImplementation(async () => { stopAccepted.resolve(); return { kind: 'turn_cancel_requested' }; });
    const coordinate = workflowDaemonProcess({ directory, sessionInput,
      onReviewEntered: async () => {
        if (rowFor(kit, 'first-hold')) firstHoldEntered.resolve();
        if (rowFor(kit, 'late-hold')) lateHoldEntered.resolve();
      },
      storage: { execute: async (operation, options) => {
        if (delayConfirmation && operation.operation === 'invocations.get' && operation.invocationId === rowFor(kit, 'first-hold')?.id) {
          delayConfirmation = false; confirmationStarted.resolve(); await releaseConfirmation.promise;
        }
        return kit.execute(operation, options);
      } },
    });
    const running = coordinate({ ...claim, attempt: 1, expectedRevision: kit.run().revision, signal: controller.signal,
      registerReviewHoldRefresh: callback => { refresh = callback; } });
    // Attach failure observation before opening the delayed network response.
    const settled = running.then(value => ({ value }), error => ({ error }));
    await preludeStarted.promise;
    await firstHoldEntered.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    delayConfirmation = true;
    const refreshing = refresh();
    const refreshed = refreshing.then(() => undefined, error => error);
    await confirmationStarted.promise;
    await answer('first-hold');
    releasePrelude.resolve();
    await lateHoldEntered.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    releaseConfirmation.resolve();
    expect(await refreshed).toBeUndefined();
    await activeStarted.promise;
    expect(kit.rows().some(row => row.index.lifecycle === 'waiting_for_capacity')).toBe(true);
    await expect(actions({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: kit.run().revision },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } }))
      .resolves.toMatchObject({ intent: 'cancel_requested' });
    controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    await stopAccepted.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(kit.run()).toMatchObject({ state: 'running', workflowCustodyState: 'pending' });
    physicallyStopped.resolve();
    expect(await settled).toMatchObject({ value: { state: 'cancelled' } });
    expect(kit.rows().filter(row => row.index.lifecycle === 'cancel_requested').map(row => ({
      lifecycle: row.index.lifecycle, blockKind: openRowProgress(kit, row.index).blockKind,
      blockId: openRowProgress(kit, row.index).invocationPath.blockId,
      frame: openRowProgress(kit, row.index).frame,
    }))).toEqual([]);
    expect(WorkflowRunSummaryV1Schema.parse(kit.run())).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled',
      heldCount: 0, attentionRequired: false });
    expect(rowFor(kit, 'scope')?.lifecycle).toBe('completed');
    expect(rowFor(kit, 'first-hold')?.lifecycle).toBe('completed');
    expect(rowFor(kit, 'late-hold')?.lifecycle).toBe('cancelled');
    expect(rowFor(kit, 'active')?.lifecycle).toBe(terminal);
    expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
    expect(rowFor(kit, 'queued-must-not-admit')).toBeUndefined();
  });

  it('parks a fail-stop parallel Run with an Agent result and a manual sibling both awaiting review', async () => {
    const runId = '714182e0-ebea-4935-8b0b-ffc3e8d7d72d';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [{
      kind: 'parallel', id: 'qa_holds', failurePolicy: 'fail_stop', branches: [
        { id: 'qa_use', blocks: [{
          kind: 'wait', id: 'qa_manual', document: { text: 'Provide the QA result', references: [], attachments: [] },
          result: { kind: 'text' },
        }] },
        { id: 'qa_generate', blocks: [step('qa_native', { pauseForReview: true })] },
      ],
    }] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary({ qa_native: { kind: 'final_text', text: 'QA_READY' } });

    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope,
    })).resolves.toMatchObject({ state: 'waiting_for_review' });
    expect(kit.run()).toMatchObject({ state: 'waiting_for_review', heldCount: 2 });
    expect(rowFor(kit, 'qa_manual')).toMatchObject({ lifecycle: 'waiting_for_review' });
    const generated = rowFor(kit, 'qa_native')!;
    expect(generated).toMatchObject({ lifecycle: 'waiting_for_review' });
    expect(openRowProgress(kit, generated)).toMatchObject({ result: 'QA_READY' });
  });

  it('advances and settles a claimed Wait parent from its completed human leaf without an Agent input', async () => {
    const runId = '81818181-8181-4181-8181-818181818181';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'wait', id: 'confirm', document: { text: 'Confirm', references: [], attachments: [] },
      result: { kind: 'json', schema: { type: 'object', properties: { confirmed: { type: 'boolean' } },
        required: ['confirmed'], additionalProperties: false } },
    }] };
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }) });
    const sessionInput = sessionInputBoundary();
    const claim = { runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness,
      acceptedEnvelope: kit.acceptedEnvelope()! };
    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })(claim))
      .resolves.toMatchObject({ state: 'waiting_for_review' });
    const held = rowFor(kit, 'confirm')!;
    const runOwner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage: kit, definitions: { get: async () => { throw new Error('unexpected_definition_read'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    });
    const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
      definitions: unexpectedWorkflowDefinitions(), runs: runOwner });
    await expect(actions({ actionId: 'workflow.run.invocations.complete_review',
      input: { runId, invocation: { recordId: held.id },
        expectedContentRevision: held.contentRevision, mode: 'use_result', value: { confirmed: true } },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' },
    })).resolves.toMatchObject({ disposition: 'completed', run: { state: 'queued' },
      invocation: { id: held.id, lifecycle: 'completed' } });
    expect(rowFor(kit, 'confirm')).toMatchObject({ id: held.id, lifecycle: 'completed' });
    expect(openRowProgress(kit, rowFor(kit, 'confirm')!).result).toEqual({ confirmed: true });
    // The claim service changes queued to claimed before handing the same
    // accepted snapshot to a replacement coordinator; this is storage state.
    await kit.execute({ operation: 'transition', runId, parentAttempt: 1,
      expectedRevision: kit.run().revision, state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })({ ...claim,
      attempt: 1, expectedRevision: kit.run().revision })).resolves.toEqual({ state: 'succeeded', settledTerminalCustody: true });
    expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
    expect(openRowProgress(kit, kit.rows().find(row => row.index.parentRecordId === null)!.index).stepProgress)
      .toMatchObject({ completed: 1, total: 1 });
    expect(openWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(kit.checkpointEnvelope()!),
    })).toMatchObject({ kind: 'available', content: { frontier: { nextBlockOrdinal: 1 }, nextSequence: '2' } });
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(sessionInput.observe).not.toHaveBeenCalled();
  });

  it.each([
    {
      failurePolicy: 'collect_outcomes' as const,
      expected: { state: 'succeeded', completedWithFailures: true },
      terminalState: 'succeeded',
    },
    {
      failurePolicy: 'fail_stop' as const,
      expected: { state: 'interrupted', reason: 'session_input_failed' },
      terminalState: 'interrupted',
    },
  ])(
    'recomputes the same $failurePolicy outcome from persisted rows after the daemon is replaced',
    async ({ failurePolicy, expected, terminalState }) => {
      const runId = '33333333-3333-4333-8333-333333333333';
      const directory = await projectDirectory();
      const definition = fanOutDefinition(failurePolicy);
      const kit = createWorkflowRunStorageTestkit({
        runId, machineId, origin: { kind: 'direct' },
        acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
      });

      let markGoodObserving!: () => void;
      const goodObserving = new Promise<void>(resolve => { markGoodObserving = resolve; });
      const first = sessionInputBoundary({ bad: 'failed' }, {
        onObserve: async (label, signal) => {
          if (failurePolicy !== 'fail_stop') return;
          if (label === 'bad') await goodObserving;
          if (label === 'good') {
            if (!signal) throw new Error('Expected the branch cancellation signal');
            markGoodObserving();
            if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            signal.throwIfAborted();
          }
        },
      });
      const lossy = storageLosingFirstSettlement(kit);
      const claim = {
        runId, attempt: 0, expectedRevision: kit.run().revision,
        accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
      };
      await expect(workflowDaemonProcess({ storage: lossy, sessionInput: first, directory })(claim as never))
        .rejects.toThrowError('simulated_daemon_loss_before_settlement');
      expect(lossy.settlementWasLost()).toBe(true);
      expect(first.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
        .not.toContain('must-not-run');
      // Nothing about the outcome survives in this process: the parent never
      // settled and the next process starts with no materialized container.
      // Under `collect_outcomes` the container itself is durably settled, so
      // reconstruction must recompute its ordered outcomes without moving a
      // terminal row back to `running` — a transition the server's invocation
      // CAS refuses and the testkit reproduces.
      expect(kit.run().state).toBe('running');
      expect(rowFor(kit, 'fan')?.lifecycle)
        .toBe(failurePolicy === 'collect_outcomes' ? 'completed' : 'needs_attention');
      if (failurePolicy === 'fail_stop') {
        const closedSibling = kit.rows().find(({ index }) => index.parentRecordId === rowFor(kit, 'fan')?.id
          && index.memberOrdinal === '0');
        expect(closedSibling?.index.lifecycle).toBe('cancelled');
      }

      const second = sessionInputBoundary();
      const replacement = workflowDaemonProcess({ storage: kit, sessionInput: second, directory });
      await expect(replacement({ ...claim, expectedRevision: kit.run().revision } as never))
        .resolves.toMatchObject(expected);
      expect(second.enqueue).not.toHaveBeenCalled();
      expect(second.observe).not.toHaveBeenCalled();
      expect(kit.run().state).toBe(terminalState);
      expect(rowFor(kit, 'bad')?.lifecycle).toBe('failed');
      expect(rowFor(kit, 'must-not-run')).toBeUndefined();
    },
  );

  it('replaces the causal failure when retrying the cancelled sibling', async () => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition: fanOutDefinition('fail_stop') });
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const siblingStarted = Promise.withResolvers<void>();
    const sessionInput = sessionInputBoundary({ bad: 'failed', good: { kind: 'cancelled' } }, {
      onObserve: async (label, signal) => {
        if (label === 'bad') await siblingStarted.promise;
        if (label !== 'good') return;
        if (!signal) throw new Error('Expected the branch cancellation signal');
        siblingStarted.resolve();
        if (!signal.aborted) {
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        }
      },
    });
    const coordinate = (attempt: number, input: typeof sessionInput) =>
      workflowDaemonProcess({ directory, storage, sessionInput: input })({
        runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope,
      });
    await expect(coordinate(0, sessionInput)).resolves.toMatchObject({ state: 'interrupted', reason: 'session_input_failed' });
    const sibling = rowFor(storage, 'good')!;
    const failure = rowFor(storage, 'bad')!;
    expect(sibling).toMatchObject({ lifecycle: 'cancelled' });
    expect(failure).toMatchObject({ lifecycle: 'failed' });

    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, storage, definitions: unexpectedWorkflowDefinitions(),
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: true }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: sibling.id }, context,
    }));
    const retry = details.invocation.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error('Expected Retry for the cancelled sibling');
    expect(retry.causalInvocationIds).toEqual(expect.arrayContaining([sibling.id, failure.id]));
    await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
      runId, expectedRevision: storage.run().revision, invocation: { recordId: sibling.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
    } })).resolves.toMatchObject({ disposition: 'accepted', run: { state: 'queued' } });
    expect(storage.rowById(sibling.id)?.index.lifecycle).toBe('superseded');
    expect(storage.rowById(failure.id)?.index.lifecycle).toBe('superseded');

    await storage.execute({ operation: 'transition', runId, parentAttempt: 1,
      expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
    vi.mocked(axios.post).mockImplementation(async (url, body) => {
      const path = new URL(url, 'http://workflow-home.test').pathname;
      if (path === `/v2/sessions/${sessionId}/pending/good/withdraw` || path === `/v2/sessions/${sessionId}/pending/bad/withdraw`) {
        return { status: 200, data: { outcome: 'already_delivered' } };
      }
      return writeSessionReadiness(url, body);
    });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending`) {
        return { status: 200, data: { pending: [] } };
      }
      return readSessionReadiness(url);
    });
    const replacement = sessionInputBoundary();
    await expect(coordinate(1, replacement)).resolves.toMatchObject({ state: 'succeeded' });
    const recovered = storage.rows().map(({ index }) => index).find(index =>
      openRowProgress(storage, index).previousAttemptRecordId === failure.id);
    expect(recovered).toMatchObject({ attempt: '1', lifecycle: 'completed' });
  });

  it.each([false, true])('keeps the tool refusal with the detached Workflow step (answered=%s)', async answered => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const answer = 'Draft checked separately.';
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [
        step('draft', {
          execution: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
            executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' },
          },
        }),
        step('publish', { input: [{ kind: 'result', producer: { blockId: 'draft', scope: { kind: 'current' } }, path: [] }] }),
      ],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary();
    const code = 'execution_run_interaction_unavailable';
    const message = 'Bash was refused. Nobody could be asked to approve it.';
    const detachedRun: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['detachedRun']> = {
      buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }),
      actionExecutor: { execute: async (actionId, input) => {
        if (actionId === 'execution.run.start') {
          const { localInputId } = input as { localInputId: string };
          return { ok: true, result: { runId: localInputId, callId: 'call', sidechainId: 'sidechain' } };
        }
        if (actionId !== 'execution.run.get') throw new Error(`Unexpected detached Action ${actionId}`);
        const { runId: id } = input as { runId: string };
        return { ok: true, result: { run: {
          runId: id, callId: 'call', sidechainId: 'sidechain', intent: 'agent',
          backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, permissionMode: 'default',
          retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1,
          inputTurns: { occurrenceId: 'occurrence', last: {
            turnId: 'turn', inputIds: [id], state: answered ? 'completed' : 'failed',
            error: { code, message, refusedTool: { name: 'Bash', readOnly: false, reasonCode: code } },
            ...(answered ? { result: { kind: 'text', value: answer } } : {}),
          } },
        } } };
      } },
    };
    await workflowDaemonProcess({ directory, storage: kit, sessionInput, detachedRun })({
      runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope,
    });
    const draft = rowFor(kit, 'draft')!;
    expect(draft.lifecycle).toBe(answered ? 'completed' : 'failed');
    const progress = openRowProgress(kit, draft);
    expect(progress.reason).toMatchObject({ code, message });
    if (answered) {
      expect(progress.result).toBe(answer);
      expect(rowFor(kit, 'publish')?.lifecycle).toBe('completed');
    } else {
      expect(progress).not.toHaveProperty('result');
      expect(rowFor(kit, 'publish')).toBeUndefined();
      expect(sessionInput.enqueue).not.toHaveBeenCalled();
    }
  });

  it.each([
    'parallel items', 'inner loop', 'inner group', 'parallel branch', 'failure handler', 'single step', 'resume', 'attention',
  ] as const)('settles only definitive provider failures caught above the body (%s)', async shape => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const providerIssue = {
      v: 1, code: 'opencode_provider_error', scope: 'primary_session', status: 'failed', source: 'agent_session_error',
      occurredAt: 2, agentId: 'opencode', failureCause: { phase: 'turn', failureReason: 'unknown', httpStatus: 500 },
    } as const;
    const quotaIssue = {
      v: 1, code: 'usage_limit', scope: 'primary_session', status: 'failed', source: 'usage_limit', occurredAt: 2,
      usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
    } as const;
    const draft = step('draft', {
      execution: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
        executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' },
      },
      result: { kind: 'json', schema: { type: 'object' } },
    });
    const innerLoop = { kind: 'loop', id: 'inner', repetition: {
      kind: 'count', count: { kind: 'literal', value: 1 },
    }, body: [draft] } as const;
    const innerGroup = { kind: 'group', id: 'inner', body: [draft] } as const;
    const body = [shape === 'inner group' ? innerGroup : shape === 'parallel items' ? draft : innerLoop, step('save')];
    const workflow = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
      version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks,
    });
    const collector: WorkflowDefinitionV1['blocks'][number] = shape === 'parallel branch'
      ? { kind: 'parallel', id: 'variants', failurePolicy: 'collect_outcomes', branches: [
          { id: 'bad', blocks: body }, { id: 'good', blocks: [step('other')] },
        ] }
      : { kind: 'loop', id: 'variants', repetition: {
          kind: 'items', items: { kind: 'literal', value: shape === 'attention' ? [0, 1] : shape === 'parallel items' ? [0, 1, 2] : [0] },
          execution: shape === 'attention' ? 'sequential' : 'parallel', failurePolicy: 'collect_outcomes',
        }, body };
    const protectedBlock: WorkflowDefinitionV1['blocks'][number] = shape === 'failure handler'
      ? { kind: 'workflow', id: 'child', workflowRef: 'builtin:child', input: {}, onFailure: { then: 'continue', steps: [step('rescue')] } }
      : collector;
    const definition = workflow(shape === 'single step' ? [draft] : [protectedBlock, step('summary')]);
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory,
      ...(shape === 'failure handler' ? { readWorkflowDefinition: async () => ({ definition: workflow(body) }) } : {}),
    });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary();
    const issued: string[] = [];
    const getRun = (id: string) => {
      const runtimeIssueV1 = shape === 'attention' && issued[1] === id ? quotaIssue : providerIssue;
      return {
        runId: id, callId: 'call', sidechainId: 'sidechain', intent: 'agent' as const,
        backendTarget: { kind: 'builtInAgent' as const, agentId: 'opencode' }, permissionMode: 'read_only' as const,
        retentionPolicy: 'resumable' as const, runClass: 'long_lived' as const, ioMode: 'request_response' as const,
        status: 'failed' as const, startedAtMs: 1, finishedAtMs: 2,
        inputTurns: { occurrenceId: 'occurrence', last: {
          turnId: 'turn', inputIds: [id], state: 'failed' as const,
          error: { code: runtimeIssueV1.code, message: 'Scripted panel failure', runtimeIssueV1 },
        } },
      };
    };
    const detachedRun: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['detachedRun']> = {
      buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }),
      actionExecutor: { execute: async (actionId, input) => {
        if (actionId === 'execution.run.start') {
          const { localInputId } = input as { localInputId: string };
          issued.push(localInputId);
          return { ok: true, result: { runId: localInputId, callId: 'call', sidechainId: 'sidechain' } };
        }
        if (actionId !== 'execution.run.get') throw new Error(`Unexpected detached Action ${actionId}`);
        return { ok: true, result: { run: getRun((input as { runId: string }).runId) } };
      } },
    };
    const claim = { runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope };
    const summary = { state: 'succeeded', completedWithFailures: true };
    if (shape === 'resume') {
      let disconnected = false;
      const severedStorage = { execute: async (...args: Parameters<typeof kit.execute>) => {
        if (disconnected) throw new Error('simulated_daemon_loss_after_item_failure');
        const [request] = args;
        const result = await kit.execute(...args);
        if (request.operation === 'invocations.fact' && request.lifecycle === 'failed') {
          const row = kit.rowById(request.invocationId);
          if (row && openRowProgress(kit, row.index).frame?.source.kind === 'item') {
            disconnected = true;
            throw new Error('simulated_daemon_loss_after_item_failure');
          }
        }
        return result;
      } };
      await expect(workflowDaemonProcess({ directory, storage: severedStorage, sessionInput, detachedRun })(claim))
        .rejects.toThrow('simulated_daemon_loss_after_item_failure');
      expect(kit.run()).toMatchObject({ state: 'running' });
      expect(rowFor(kit, 'variants')?.lifecycle).toBe('running');
      expect(rowFor(kit, 'summary')).toBeUndefined();
      await expect(workflowDaemonProcess({ directory, storage: kit, sessionInput, detachedRun })({
        ...claim, expectedRevision: kit.run().revision,
      })).resolves.toMatchObject(summary);
      expect(issued).toHaveLength(1);
    } else {
      await expect(workflowDaemonProcess({ directory, storage: kit, sessionInput, detachedRun })(claim))
        .resolves.toMatchObject(shape === 'single step' ? { state: 'interrupted', reason: providerIssue.code }
          : shape === 'attention' ? { state: 'interrupted', reason: quotaIssue.code } : summary);
    }

    const rows = kit.rows().map(({ index }) => ({ index, progress: openRowProgress(kit, index) }));
    const failures = rows.filter(({ progress }) => progress.reason?.code === providerIssue.code);
    const drafts = failures.filter(({ progress }) => progress.invocationPath.blockId === 'draft');
    expect(drafts).toHaveLength(shape === 'parallel items' ? 3 : 1);
    expect(drafts.every(({ index }) => index.lifecycle === 'failed')).toBe(true);
    if (shape === 'single step') {
      expect(kit.run()).toMatchObject({ state: 'interrupted', workflowCustodyState: 'pending' });
      return;
    }

    const expectedRows = shape === 'parallel items' ? ['item', 'item', 'item', 'step', 'step', 'step']
      : shape === 'inner group' ? ['group', 'item', 'step']
        : shape === 'parallel branch' ? ['branch', 'iteration', 'loop', 'step']
          : shape === 'failure handler' ? ['iteration', 'loop', 'step', 'workflow']
            : ['item', 'iteration', 'loop', 'step'];
    expect(failures.map(({ progress }) => progress.frame?.source.kind ?? progress.blockKind).sort()).toEqual(expectedRows);
    expect.soft(failures.filter(({ index }) => index.lifecycle !== 'failed').map(({ index, progress }) => ({
      path: progress.invocationPath, frame: progress.frame?.source.kind, lifecycle: index.lifecycle,
    }))).toEqual([]);
    expect(rowFor(kit, 'save')).toBeUndefined();
    if (shape === 'attention') {
      expect(kit.run()).toMatchObject({ state: 'interrupted', workflowCustodyState: 'pending' });
      const held = rows.find(({ progress }) => progress.blockKind === 'step' && progress.reason?.code === quotaIssue.code);
      expect(held?.index.lifecycle).toBe('needs_attention');
      expect(rows.filter(({ progress }) => progress.reason?.code === quotaIssue.code && progress.frame)
        .map(({ index }) => index.lifecycle)).toEqual(['needs_attention', 'needs_attention']);
      if (!held) throw new Error('missing quota-limited step');
      const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: kit,
        definitions: unexpectedWorkflowDefinitions(), resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
        observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({ runId, progress, machineId,
          credentials: { token: 'token', encryption: null }, getRun: async ({ runId: id }) => ({ run: getRun(id) }),
        }),
      });
      const context = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'safe-yolo' } as const;
      const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
        actionId: 'workflow.run.invocations.get', input: { runId, invocationId: held.index.id }, context,
      }));
      const retry = details.invocation.recoveryAvailability?.retry;
      expect(retry).toMatchObject({ kind: 'available', causalInvocationIds: expect.arrayContaining([held.index.id]) });
      if (retry?.kind !== 'available') throw new Error('quota-limited item must be retryable');
      expect(retry.causalInvocationIds.filter(id => failures.some(({ index }) => index.id === id))).toEqual([]);
      await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
        runId, expectedRevision: kit.run().revision, invocation: { recordId: held.index.id },
        causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' },
      } })).resolves.toMatchObject({ disposition: 'accepted', run: { state: 'queued' }, invocation: { attempt: '1' } });
      return;
    }
    if (shape === 'failure handler') expect(rowFor(kit, 'rescue')?.lifecycle).toBe('completed');
    if (shape === 'parallel branch') expect(rowFor(kit, 'other')?.lifecycle).toBe('completed');
    expect(rowFor(kit, 'summary')?.lifecycle).toBe('completed');
    expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
  });

  it('rebinds a loop source and its durable frontier to persisted producer rows in a replacement process', async () => {
    const runId = '44444444-4444-4444-8444-444444444444';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [
        step('seed', { result: { kind: 'json', schema: { type: 'number' } } }),
        {
          kind: 'loop',
          id: 'counted',
          repetition: {
            kind: 'count',
            count: { kind: 'result', producer: { blockId: 'seed', scope: { kind: 'current' } }, path: [] },
          },
          body: [step('work')],
        },
      ],
      finalOutput: { kind: 'result', producer: { blockId: 'counted', scope: { kind: 'current' } }, path: [] },
      observationFingerprint: { kind: 'result', producer: { blockId: 'seed', scope: { kind: 'current' } }, path: [] },
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });
    const seeded = sessionInputBoundary();
    // `seed` declares a numeric result contract, so the Session leaf must
    // return the exact decodable text the loop count resolves from.
    seeded.observe.mockImplementation(async (request: Readonly<{ localId: string }>) => ({
      ok: true as const, sessionId, localId: request.localId,
      result: { kind: 'final_text' as const, text: request.localId === 'seed' ? '3' : request.localId },
    }));
    // Lose the daemon between the loop's three iterations: `seed` and the first
    // `work` are durable, the loop frontier has advanced, and nothing about
    // the resolved count or the previous iteration survives in memory.
    let settled = 0;
    let crashed = false;
    const lossy = {
      execute: async (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => {
        if (String(operation.operation) === 'invocations.admit' && settled >= 2 && !crashed) {
          crashed = true;
          throw new Error('simulated_daemon_loss_mid_loop');
        }
        const result = await kit.execute(operation, options);
        if (String(operation.operation) === 'invocations.fact' && String(operation.lifecycle) === 'completed') settled += 1;
        return result;
      },
    };
    const claim = {
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    };
    await expect(workflowDaemonProcess({ storage: lossy, sessionInput: seeded, directory })(claim as never))
      .rejects.toThrowError('simulated_daemon_loss_mid_loop');
    expect(seeded.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['seed', 'work']);
    const loopRow = rowFor(kit, 'counted');
    expect(openRowProgress(kit, loopRow!).container).toMatchObject({
      kind: 'loop', mode: 'count', count: '3', nextMemberIndex: '1',
    });

    const replacement = sessionInputBoundary();
    const result = await workflowDaemonProcess({ storage: kit, sessionInput: replacement, directory })({
      ...claim, expectedRevision: kit.run().revision,
    });
    const { settledTerminalCustody, ...durableOutcome } = result;
    expect(settledTerminalCustody).toBe(true);
    const output = [{ work: 'work' }, { work: 'work' }, { work: 'work' }];
    expect(durableOutcome).toMatchObject({
      state: 'succeeded',
      finalOutput: output,
      finalResult: { result: { kind: 'json', value: output }, producerInvocation: { recordId: loopRow!.id } },
      observationFingerprint: 3,
    });
    // The replacement resolves the count from the persisted `seed` row rather
    // than a rescanned name, replays nothing, and runs only iteration one.
    expect(replacement.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['work', 'work']);
    expect(kit.run().state).toBe('succeeded');

    const committed = await kit.execute({ operation: 'get', runId });
    const completedRestart = sessionInputBoundary();
    await expect(workflowDaemonProcess({ storage: kit, sessionInput: completedRestart, directory })({
      ...claim, expectedRevision: kit.run().revision,
    })).resolves.toEqual(durableOutcome);
    expect(completedRestart.enqueue).not.toHaveBeenCalled();
    await expect(kit.execute({ operation: 'get', runId })).resolves.toEqual(committed);
  });

  it('keeps evaluate-loop body edits open and reconstructs evaluator outcomes without replaying turns', async () => {
    const runId = '55555555-5555-4555-8555-555555555555';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [{
        kind: 'loop', id: 'judged',
        repetition: {
          kind: 'evaluate', maxIterations: 3, history: 'all',
          evaluator: step('evaluate', {
            result: { kind: 'decision', decisions: ['continue', 'stop'] },
          }),
        },
        body: [step('body')],
      }],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });
    const first = sessionInputBoundary();
    let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId, definitions: unexpectedWorkflowDefinitions(),
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      storage: { ...kit, execute: async (...args: Parameters<typeof kit.execute>) => {
        const [operation] = args;
        if (operation.operation !== 'run-revisions.submit') return await kit.execute(...args);
        if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
        return await submitRevision({ ...WorkflowRunRevisionSubmissionV1Schema.parse({
          runId: operation.runId, requestId: operation.requestId, revisionRecord: operation.revisionRecord,
        }), editorAccountId: accountId, editedAtMs: 42 });
      } },
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: authorization.admittedPermissionCeiling,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
    const reviseBody = async () => {
      const { editor } = await owner.execute({
        actionId: 'workflow.run.get', input: { runId, includeEditableSteps: true, includeUsage: false }, context,
      });
      if (editor?.kind !== 'available') throw new Error(`Run editor is unavailable: ${editor?.reason ?? 'missing'}`);
      expect(editor.steps).toContainEqual(expect.objectContaining({
        blockId: 'body', remainingPieces: null, fields: expect.arrayContaining(['timeLimit']),
      }));
      const blocks = editor.definition.blocks.map(block => block.kind === 'loop' ? { ...block,
        body: block.body.map(member => member.kind === 'step' ? { ...member, timeoutMs: 10_000 } : member),
      } : block);
      await expect(owner.execute({ actionId: 'workflow.run.update', context,
        input: { runId, requestId: 'edit-next-body', expectedRevision: editor.revision, definition: { ...editor.definition, blocks } },
      })).resolves.toEqual({ kind: 'accepted', revision: 1 });
    };
    let bodyObservations = 0;
    first.observe.mockImplementation(async (request: Readonly<{ localId: string }>) => {
      if (request.localId === 'body') {
        bodyObservations += 1;
        if (bodyObservations === 2) await reviseBody();
        if (bodyObservations === 3) throw new Error('simulated_daemon_loss_before_third_evaluator');
        return {
          ok: true as const, sessionId, localId: request.localId,
          result: { kind: 'final_text' as const, text: 'body-result' },
        };
      }
      return {
        ok: true as const, sessionId, localId: request.localId,
        result: { kind: 'final_text' as const, text: JSON.stringify('continue') },
      };
    });
    const claim = {
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    };
    await expect(workflowDaemonProcess({ storage: kit, sessionInput: first, directory })({
      ...claim, registerRunRevisionSubmission: submit => { submitRevision = submit; },
    })).rejects.toThrowError('simulated_daemon_loss_before_third_evaluator');

    const replacement = sessionInputBoundary();
    replacement.observe.mockImplementation(async (request: Readonly<{ localId: string }>) => ({
      ok: true as const, sessionId, localId: request.localId,
      result: {
        kind: 'final_text' as const,
        text: request.localId === 'evaluate' ? JSON.stringify('stop') : 'body-result',
      },
    }));
    await expect(workflowDaemonProcess({ storage: kit, sessionInput: replacement, directory })({
      ...claim, expectedRevision: kit.run().revision,
    } as never)).resolves.toMatchObject({ state: 'succeeded' });

    const evaluatorInputs = kit.rows()
      .map(({ index }) => openRowProgress(kit, index))
      .filter((progress) => progress.invocationPath.blockId === 'evaluate')
      .sort((left, right) => {
        const leftIndex = left.invocationPath.scope.find((part) => part.kind === 'iteration')?.index ?? 0;
        const rightIndex = right.invocationPath.scope.find((part) => part.kind === 'iteration')?.index ?? 0;
        return leftIndex - rightIndex;
      })
      .map((progress) => isWorkflowJsonObject(progress.input) && Array.isArray(progress.input.input)
        ? progress.input.input
        : []);
    expect(evaluatorInputs).toEqual([
      [],
      [{ kind: 'evaluation_history', evaluations: ['continue'] }],
      [{ kind: 'evaluation_history', evaluations: ['continue', 'continue'] }],
    ]);

    const completedRestart = sessionInputBoundary();
    await expect(workflowDaemonProcess({ storage: kit, sessionInput: completedRestart, directory })({
      ...claim, expectedRevision: kit.run().revision,
    } as never)).resolves.toMatchObject({ state: 'succeeded' });
    expect(completedRestart.enqueue).not.toHaveBeenCalled();
  });
});

describe('composed control across admitted siblings', () => {
  it('closes a held native result while retaining a completed fail-stop sibling', async () => {
    const runId = '50505050-5050-4050-8050-505050505050';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [{
        kind: 'parallel',
        id: 'fan',
        failurePolicy: 'fail_stop',
        branches: [
          { id: 'held', blocks: [step('held-turn', { pauseForReview: true }), step('must-not-start')] },
          { id: 'failure', blocks: [step('failed-turn')] },
          { id: 'completed', blocks: [step('completed-turn')] },
        ],
      }],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });

    const sessionInput = sessionInputBoundary({ 'failed-turn': 'failed' }, {
      onObserve: async (label) => {
        if (label !== 'failed-turn') return;
        await vi.waitFor(() => {
          expect(rowFor(kit, 'held-turn')?.lifecycle).toBe('waiting_for_review');
          expect(rowFor(kit, 'completed-turn')?.lifecycle).toBe('completed');
        });
      },
    });
    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    })).resolves.toMatchObject({ state: 'interrupted' });
    expect(rowFor(kit, 'failed-turn')?.lifecycle).toBe('failed');
    const held = rowFor(kit, 'held-turn')!;
    expect(held.lifecycle).toBe('cancelled');
    expect(openRowProgress(kit, held)).toMatchObject({ reason: { code: expect.stringMatching(/^container_fail_stop:/) } });
    expect(openRowProgress(kit, rowFor(kit, 'completed-turn')!)).toMatchObject({ result: 'completed-turn' });
    expect(rowFor(kit, 'must-not-start')).toBeUndefined();
  });

  it('drains an already admitted fail-stop sibling instead of aborting it when pause closes the next admission', async () => {
    const runId = '55555555-5555-4555-8555-555555555555';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [{
        kind: 'parallel',
        id: 'fan',
        failurePolicy: 'fail_stop',
        branches: [
          { id: 'slow', blocks: [step('slow-1')] },
          { id: 'quick', blocks: [step('quick-1'), step('quick-2')] },
        ],
      }],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });

    let releaseSlow!: () => void;
    const slowSettles = new Promise<void>((resolve) => { releaseSlow = resolve; });
    let markSlowAdmitted!: () => void;
    const slowAdmitted = new Promise<void>((resolve) => { markSlowAdmitted = resolve; });
    let slowAborted = false;
    const sessionInput = sessionInputBoundary({}, {
      onObserve: async (label, signal) => {
        // Pause tests an already admitted sibling, not competing preparation.
        if (label === 'quick-1') await slowAdmitted;
        if (label !== 'slow-1') return;
        markSlowAdmitted();
        signal?.addEventListener('abort', () => { slowAborted = true; });
        await slowSettles;
      },
    });

    let pauseRequested = false;
    const storage = {
      execute: async (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => {
        if (!pauseRequested && String(operation.operation) === 'invocations.fact' && String(operation.lifecycle) === 'completed') {
          // `quick-1` is the only leaf that can settle while `slow-1` is gated.
          pauseRequested = true;
          const committed = await kit.execute(operation, options);
          kit.requestControl('pause_requested');
          return committed;
        }
        const result = await kit.execute(operation, options);
        // Release the admitted sibling only once the coordinator has actually
        // observed the pause at the next admission boundary.
        if (pauseRequested && String(operation.operation) === 'get') setTimeout(releaseSlow, 0);
        return result;
      },
    };

    await expect(workflowDaemonProcess({ storage, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    } as never)).resolves.toMatchObject({ state: 'paused' });

    expect(slowAborted).toBe(false);
    expect(rowFor(kit, 'slow-1')?.lifecycle).toBe('completed');
    expect(rowFor(kit, 'quick-1')?.lifecycle).toBe('completed');
    expect(rowFor(kit, 'quick-2')).toBeUndefined();
    expect(kit.run().state).toBe('paused');
  });
});

describe('composed durable rows carry no fabricated defaults', () => {
  it('admits omitted-concurrency siblings together and persists no capacity wait or observation deadline', async () => {
    const runId = '66666666-6666-4666-8666-666666666666';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [{
        kind: 'parallel',
        id: 'fan',
        failurePolicy: 'collect_outcomes',
        branches: [
          { id: 'left', blocks: [step('left-1')] },
          { id: 'right', blocks: [step('right-1')] },
        ],
      }],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });
    // Neither sibling may settle before both are admitted. A fabricated
    // concurrency fallback of one would deadlock this gate rather than merely
    // reordering work.
    let admitted = 0;
    let releaseBoth!: () => void;
    const bothAdmitted = new Promise<void>((resolve) => { releaseBoth = resolve; });
    const sessionInput = sessionInputBoundary({}, {
      onObserve: async () => {
        admitted += 1;
        if (admitted >= 2) releaseBoth();
        await bothAdmitted;
      },
    });
    const lifecycles: string[] = [];
    const storage = {
      execute: async (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => {
        if (typeof operation.lifecycle === 'string') lifecycles.push(operation.lifecycle);
        return await kit.execute(operation, options);
      },
    };
    await expect(workflowDaemonProcess({ storage, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    } as never)).resolves.toMatchObject({ state: 'succeeded' });
    expect(admitted).toBe(2);
    expect(lifecycles).not.toContain('waiting_for_capacity');
    for (const row of kit.rows()) {
      expect(openRowProgress(kit, row.index).observationDeadline).toBeUndefined();
    }
  }, 20_000);

  it('queues only an authored container limit and persists one absolute deadline only for an authored timeout', async () => {
    const runId = '77777777-7777-4777-8777-777777777777';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [{
        kind: 'parallel',
        id: 'fan',
        failurePolicy: 'collect_outcomes',
        maxConcurrent: 1,
        branches: [
          { id: 'first', blocks: [step('untimed')] },
          { id: 'second', blocks: [step('timed', { timeoutMs: 60_000 })] },
        ],
      }],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });
    const lifecycles: string[] = [];
    const storage = {
      execute: async (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => {
        const response = await kit.execute(operation, options);
        if (operation.operation === 'invocations.admit') {
          lifecycles.push(...operation.invocations.flatMap(row => row.lifecycle ? [row.lifecycle] : []));
        }
        return response;
      },
    };
    await expect(workflowDaemonProcess({ storage, sessionInput: sessionInputBoundary(), directory })({
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    } as never)).resolves.toMatchObject({ state: 'succeeded' });
    expect(lifecycles).toContain('waiting_for_capacity');
    expect(openRowProgress(kit, rowFor(kit, 'untimed')!).observationDeadline).toBeUndefined();
    expect(openRowProgress(kit, rowFor(kit, 'timed')!).observationDeadline).toMatchObject({ kind: 'at' });
  });
});

describe('composed off-page child attention discovery', () => {
  it('finds a nested attention row beyond the first page and opens its private progress at the Action host', async () => {
    const runId = '88888888-8888-4888-8888-888888888888';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [
        step('opening'),
        {
          kind: 'parallel',
          id: 'fan',
          failurePolicy: 'collect_outcomes',
          branches: [{ id: 'stuck', blocks: [step('awaiting-human')] }],
        },
      ],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
      // One row per page, so the nested attention row cannot be on page one.
      invocationPageSize: 1,
    });
    const lossy = storageLosingFirstSettlement(kit);
    await expect(workflowDaemonProcess({
      storage: lossy,
      sessionInput: sessionInputBoundary({ 'awaiting-human': 'needs_attention' }),
      directory,
    })({
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    } as never)).rejects.toThrowError('simulated_daemon_loss_before_settlement');
    // The parent never settled, so the actionable child row — not a parent
    // state — is the only attention signal available to an observer.
    expect(kit.run().state).toBe('running');

    const runOwner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId,
      storage: kit,
      definitions: { get: vi.fn() },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      prepareWorkspace: async () => ({
        ok: true,
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
      }),
    });
    const workflowActions = createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: async () => true,
      definitions: unexpectedWorkflowDefinitions(),
      runs: runOwner,
    });
    const context = { surface: 'rpc' as const, authority: 'account_automation' as const };
    const invoke = async (actionId: string, input: unknown) => await workflowActions({ actionId, input, context } as never);

    type InvocationDetail = Readonly<{
      invocation: Readonly<{ progress: Readonly<{ invocationPath: Readonly<{ blockId: string; scope: readonly unknown[] }> }> }>;
    }>;
    let cursor: string | undefined;
    let pages = 0;
    let attentionPage = 0;
    let attention: InvocationDetail | undefined;
    do {
      const page = await invoke('workflow.run.invocations.list', {
        runId, lifecycles: ['waiting_for_approval', 'needs_attention', 'cancel_requested', 'outcome_uncertain'],
        ...(cursor ? { cursor } : {}),
      }) as Readonly<{ invocations: readonly WorkflowRunInvocationIndexV1[]; nextCursor?: string }>;
      pages += 1;
      for (const index of page.invocations) {
        // Exact private detail is opened only at the authorized Action host;
        // the server page carries structural index columns alone.
        const detail = await invoke('workflow.run.invocations.get', { runId, invocationId: index.id }) as InvocationDetail;
        if (detail.invocation.progress.invocationPath.blockId !== 'awaiting-human') continue;
        attention = detail;
        attentionPage = pages;
      }
      cursor = page.nextCursor;
    } while (cursor && !attention);
    expect(attention).toBeDefined();
    expect(attentionPage).toBeGreaterThan(1);
    expect(attention!.invocation.progress.invocationPath).toMatchObject({
      blockId: 'awaiting-human',
      scope: [{ kind: 'branch', blockId: 'fan', branchId: 'stuck' }],
    });

    // The server's indexed actionable predicate is owned and proven by
    // `workflowRunService.integration.spec.ts`; this asserts the composed CLI
    // path surfaces it instead of waiting out the caller's deadline.
    await expect(invoke('workflow.run.wait', { runId, timeoutSeconds: 1 }))
      .resolves.toMatchObject({ observation: 'needs_attention' });
  });
});

describe('composed Git workspace through the canonical SCM owner', () => {
  it('uses canonical path normalization and exercises shared plus revision-pinned worktree modes without force-removal', async () => {
    // Cross-platform path normalization stays with the canonical owner. No
    // test-only path helper is introduced here.
    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId, directory: '~/repo/packages/app' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [step('only')] },
      env: { NODE_ENV: 'test', HOME: '/Users/alice' },
      platform: 'darwin',
      pathIsDirectory: async (path) => path === '/Users/alice/repo/packages/app',
      inspectLocation: async () => ({ inspection: { rootPath: '/Users/alice/repo' } }),
    })).resolves.toMatchObject({
      ok: true,
      workspaceTarget: { project: { directory: '/Users/alice/repo/packages/app', checkoutRootPath: '/Users/alice/repo' } },
    });
    expect(normalizeWorkflowProjectTarget({
      projectTarget: { machineId, directory: 'C:\\Users\\alice2\\repo' },
      env: { NODE_ENV: 'test', USERPROFILE: 'C:\\Users\\alice' },
      platform: 'win32',
    })).toMatchObject({ directory: 'C:\\Users\\alice2\\repo' });

    const execFileAsync = promisify(execFile);
    const root = await mkdtemp(join(tmpdir(), 'happier-composed-workspace-'));
    const git = createGitWorkflowWorkspaceTestDependencies();
    try {
      const directory = join(root, 'packages', 'app');
      await mkdir(directory, { recursive: true });
      await writeFile(join(root, 'README.md'), 'original\n', 'utf8');
      await writeFile(join(directory, 'index.ts'), 'export const fixture = true;\n', 'utf8');
      await execFileAsync('git', ['init', '--initial-branch=main'], { cwd: root });
      await execFileAsync('git', ['add', 'README.md', 'packages/app/index.ts'], { cwd: root });
      await execFileAsync('git', [
        '-c', 'user.name=Workflow Test',
        '-c', 'user.email=workflow-test@example.invalid',
        'commit', '-m', 'test: seed composed workspace',
      ], { cwd: root });
      const revision = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
      await writeFile(join(root, 'README.md'), 'unstaged-after-staged\n', 'utf8');
      await writeFile(join(root, 'untracked.txt'), 'untracked\n', 'utf8');
      const dirtyStatus = (await execFileAsync('git', ['status', '--short'], { cwd: root })).stdout;
      expect(dirtyStatus).not.toBe('');

      const projectWorkspace = { machineId, directory, checkoutRootPath: root };
      // Shared checkout reuses the exact dirty source through the real SCM
      // owner. There is no reset, merge, commit, or force-removal here.
      const shared = await resolveWorkflowWorkspace({
        selection: { kind: 'project_checkout' },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace,
        runId: 'run-composed-git',
        logicalInvocationRecordId: 'shared',
        deps: {},
      });
      expect(shared).toEqual({ ok: true, workspace: projectWorkspace });

      const created = await resolveWorkflowWorkspace({
        selection: { kind: 'new_worktree', source: { kind: 'workflow' } },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace,
        runId: 'run-composed-git',
        logicalInvocationRecordId: 'isolated',
        deps: git,
      });
      expect(created).toMatchObject({
        ok: true,
        workspace: { machineId, checkout: { kind: 'git_worktree' } },
      });
      if (!created.ok) throw new Error(created.code);
      expect(created.workspace.checkoutRootPath).not.toBe(root);
      expect(created.workspace.directory).toBe(join(created.workspace.checkoutRootPath, 'packages', 'app'));
      // A workflow fork is committed-only: dirty and untracked source state
      // stays at the source and never enters the new worktree.
      expect(await readFile(join(created.workspace.checkoutRootPath, 'README.md'), 'utf8')).toBe('original\n');
      await expect(readFile(join(created.workspace.checkoutRootPath, 'untracked.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: created.workspace.checkoutRootPath })).stdout.trim()).toBe(revision);
      expect(await readFile(join(root, 'README.md'), 'utf8')).toBe('unstaged-after-staged\n');

      // The coordinator row-local resolver binds from-step scope through the
      // same durable store owner used by execution.
      const store = createInMemoryWorkflowCoordinatorStore();
      const sourceKey = workflowInvocationKey({ runId: 'run-composed-git', blockId: 'a', scope: [], attempt: 0 });
      await store.ensureIntent({ key: sourceKey, recordId: 'inv-a', runId: 'run-composed-git', blockKind: 'step', blockId: 'a', memberOrdinal: '0', path: { blockId: 'a', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'completed', workspace: { descriptor: projectWorkspace } });
      const targetKey = workflowInvocationKey({ runId: 'run-composed-git', blockId: 'b', scope: [], attempt: 0 });
      const target = await store.ensureIntent({ key: targetKey, recordId: 'inv-b', runId: 'run-composed-git', blockKind: 'step', blockId: 'b', memberOrdinal: '1', path: { blockId: 'b', scope: [] }, attempt: 0, acceptedAtMs: 2, lifecycle: 'admitting' });
      const resolver = createCoordinatorWorkspaceResolver({
        store,
        projectWorkspace,
        scm: { verifyRecordedWorkspace: async () => 'available' as const },
      });
      await expect(resolver({
        runId: 'run-composed-git',
        definition: { version: 1, inputs: [], defaults: {}, blocks: [step('b')] },
        step: { id: 'b', execution: { workspace: { kind: 'from_step', producer: { blockId: 'a', scope: { kind: 'current' } } } } },
        invocation: target,
        scope: [],
        producerBinding: createWorkflowProducerBinding({ runId: 'run-composed-git', store,
          frame: { scope: [], blocks: [step('a'), step('b')] } }),
      })).resolves.toMatchObject({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('composed Session approvals and observation deadlines', () => {
  it('passes permission ceilings and authored timeouts through canonical Session owners', async () => {
    const workspace = { machineId, directory: '/repo', checkoutRootPath: '/repo' } as const;
    const executionTarget = { kind: 'session' } as const;
    // A broader step permission than the immutable admitted ceiling is
    // rejected by the canonical Session leaf before any Session mutation.
    const deniedPrepare = vi.fn();
    const deniedEnqueue = vi.fn();
    const denied = createWorkflowSessionStepExecutor({
      credentials: { token: 'token' } as never,

      prepareConversation: deniedPrepare,
      materializeConversation: vi.fn(),
      sessionInput: { enqueue: deniedEnqueue, observe: vi.fn(), cancel: vi.fn() },
    });
    await expect(denied({
      runId: 'run-approvals',
      step: {},
      invocation: { logicalInvocationRecordId: 'inv-1' },
      input: { text: 'work', references: [], attachments: [], values: [] },
      execution: { permissionMode: 'safe-yolo' },
      authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } },
      workspace,
      onInputAccepted: vi.fn(),
    } as never)).resolves.toEqual({ kind: 'failed', code: 'workflow_permission_escalation_denied' });
    expect(deniedPrepare).not.toHaveBeenCalled();
    expect(deniedEnqueue).not.toHaveBeenCalled();

    // Omitted timeoutMs means no authored observation deadline through the
    // real coordinator plus the real Session leaf. A present timeout persists
    // one absolute deadline. Neither path invents a numeric fallback.
    const store = createInMemoryWorkflowCoordinatorStore();
    const observedDeadlines: Array<unknown> = [];
    const enqueue = vi.fn(async () => ({ status: 'accepted' as const, localId: 'local-1' }));
    const observe = vi.fn(async (input: Parameters<typeof import('./stepExecution').observeWorkflowSessionInputResult>[0]) => {
      const acceptedAtMs = Date.now();
      await input.onInputMaterialized?.(acceptedAtMs);
      // An initial observation derives its deadline from the persisted input;
      // a reobservation receives the already frozen absolute deadline instead.
      observedDeadlines.push(input.deadlineMs ?? (input.timeoutAfterInputMs === undefined
        ? undefined : acceptedAtMs + input.timeoutAfterInputMs));
      return { ok: true as const, sessionId: 'session-1', localId: 'local-1', result: { kind: 'final_text' as const, text: 'done' } };
    });
    const sessionOwner = createWorkflowSessionStepExecutor({
      credentials: { token: 'token' } as never,

      prepareConversation: async () => ({ kind: 'workflow_session_conversation', existing: null }),
      materializeConversation: async () => ({ sessionId: 'session-1', machineAdmissionTransport: vi.fn() }),
      sessionInput: { enqueue: enqueue as never,
        observe: observe as never,
        cancel: vi.fn() as never,
      },
    });
    const coordinator = createWorkflowCoordinator({
      store,
      executeStep: sessionOwner,
      resolveWorkspace: async () => ({ ok: true as const, workspace }),
    });
    const definition = {
      version: 1 as const,
      inputs: [],
      defaults: { agentTarget },
      blocks: [
        step('no-timeout'),
        step('with-timeout', { timeoutMs: 60_000 }),
      ],
    };
    await expect(coordinator.run({ runId: 'run-deadlines', definition, inputs: {}, executionTarget, authorization }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(observe).toHaveBeenCalledTimes(2);
    expect(observedDeadlines[0]).toBeUndefined();
    expect(typeof observedDeadlines[1]).toBe('number');
  });
});

describe('composed practical large Run without invented limits', () => {
  it.each(['authored_blocks', 'loop_items'] as const)('executes 500 ordered Session inputs through the production Run owner (%s)', async shape => {
    const runId = '99999999-9999-4999-8999-999999999999';
    const directory = await projectDirectory();
    // 50 practical file names repeated 10 times preserve order and
    // duplicates. This fixture proves no item/invocation quota rejects a
    // valid large Run; it does not add a product limit or timeout.
    const files = Array.from({ length: 500 }, (_, index) => `src/file-${index % 50}.ts`);
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: shape === 'authored_blocks' ? files.map((file, index) => step(`process-${index}`, {
        document: { text: file, references: [], attachments: [] },
      })) : [{
        kind: 'loop',
        id: 'files',
        repetition: {
          kind: 'items',
          items: { kind: 'literal', value: files },
          execution: 'sequential',
          failurePolicy: 'collect_outcomes',
        },
        body: [step('process', { input: [{ kind: 'item', field: 'value' }] })],
      }],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary();
    const coordinate = workflowDaemonProcess({ storage: kit, sessionInput, directory });
    await expect(coordinate({ protocol: 'v3', automationId: null, runId, attempt: 0, expectedRevision: 0,
      accountCurrentness: currentness, acceptedSnapshotEnvelope: acceptedEnvelope } as never))
      .resolves.toMatchObject({ state: 'succeeded' });
    // Count the actual Session transport boundary, not the internal step dispatcher.
    expect(sessionInput.enqueue).toHaveBeenCalledTimes(files.length);
    expect(sessionInput.observe).toHaveBeenCalledTimes(files.length);
    expect(sessionInput.cancel).not.toHaveBeenCalled();
    const sent = sessionInput.enqueue.mock.calls.map(([request]) => request.text);
    if (shape === 'authored_blocks') expect(sent.map(leafLabel)).toEqual(files);
    else for (const [index, text] of sent.entries()) expect(text).toContain(files[index]);
    const processed = kit.rows().map(row => openRowProgress(kit, row.index))
      .filter(progress => progress.blockKind === 'step');
    expect(processed).toHaveLength(500);
    expect(processed.map(progress => progress.result)).toEqual(shape === 'authored_blocks' ? files : files.map(() => 'process'));
    // Reconstructing the settled Run must not replay any admitted block effect.
    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })({
      protocol: 'v3', automationId: null, runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedSnapshotEnvelope: acceptedEnvelope } as never))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(sessionInput.enqueue).toHaveBeenCalledTimes(files.length);
  }, 120_000);
});
