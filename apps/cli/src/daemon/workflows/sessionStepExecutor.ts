import { WORKFLOW_STEP_STOPPED_BY_PERSON } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { projectWorkflowSessionStartApprovalDefaults } from './workflowActionContext';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { TeamSessionCreationPolicyV1 } from '@happier-dev/protocol/teams/team';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readAgentSessionCloudLaunchV1 } from '@happier-dev/protocol/runtime';
import { readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/ui/logger';
import { readRequesterSessionCustodyRefusalCode } from '@/daemon/sessionEncryption/requesterCurrentness';
import { parsePermissionIntentAlias, resolveAgentExecutionTargetFromSessionMetadata } from '@happier-dev/agents';
import { buildExecutionRunResultContractPrompt } from '@happier-dev/protocol/execution/runs/resultContract';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { ReviewModelOutputV1Schema, ReviewTryItModelOutputV1Schema } from '@happier-dev/protocol/reviews/reviewModelOutputV1';
import type { ReviewVerificationScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { reviewTryItViewIdV1 } from '@happier-dev/protocol/reviews/reviewTryItViewIdV1';
import { browserViewportEmulationForSizeV1, type BrowserViewportEmulationV1 } from '@happier-dev/protocol/browser/input/v1';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, BROWSER_VIEW_OPEN_ACTION_ID_V1, BROWSER_VIEW_SET_VIEWPORT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { workflowLocatorRepairSearchRunIdV1, workflowLocatorRepairViewIdV1 } from '@happier-dev/protocol/workflows/workflowLocatorRepairV1';
import { BROWSER_RECORDING_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/recordingActionIds';
import { REVIEW_CURRENT_FINDINGS_GUIDANCE } from '@/agent/reviews/prompt/buildStandardReviewPrompt';
import { resolveWorkflowStepResultContractV1, WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS } from '@happier-dev/protocol/workflows/workflowV1';
import { EXISTING_SESSION_FIELD_APPLICATIONS } from '@happier-dev/protocol/sessions/authoring/existingSessionFieldApplication';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { parseSpecialCommand } from '@happier-dev/protocol/sessions/messages/special-commands';
import { areSessionCapabilitySelectionsEquivalentV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { projectConnectedServiceBindingsForChild } from '@happier-dev/protocol/connect/connected-service-bindings';
import { formatWorkflowStepSessionTitle } from '@happier-dev/protocol/workflows/workflowStepLabel';
import type { SessionInputAttention } from '@/session/services/sessionInputAttention';
import { cancelSessionInput } from '@/session/services/cancelSessionInput';
import { discardPendingQueueV2Messages, readPendingQueueV2DeliveryStatusByLocalIdFromServer, withdrawPendingQueueV2Message } from '@/api/session/pendingQueueV2Transport';
import { readAdmittedAgentCatalogSnapshotForRequest } from '@/agent/catalog/snapshot';
import { resolveSessionCreationAgentTarget } from '@/session/creation/resolveSessionCreationAgentTarget';
import type { CliActionDepsParams } from '@/session/actions/cliActionDeps/types';
import type { CreateSpawnedSessionParams } from '@/session/services/createSpawnedSession';
import { buildSessionCreationCorrespondence } from '@/session/shared/sessionCreationCorrespondence';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import type { SessionDirectoryIntentV1, SessionNonPathDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import { createSessionCreationSpawnNonce } from '@/session/shared/spawnNonce';
import {
  assertWorkflowSessionPrimaryTeam,
  createWorkflowStepAccountSettingsScope,
  deriveWorkflowSessionCreationTag,
  resolveScopedWorkflowOriginSessionRoles,
  resolveWorkflowSessionTeamAccess,
  type WorkflowRunSessionStartupScope,
  type WorkflowStepAccountSettingsScope,
} from './workflowSessionStartup';
import { isSessionNamedByHeldWorkflowStart, readHeldWorkflowStepAccounts } from './heldWorkflowStepSession';
import { resolveWorkflowSessionLaunch } from './sessionStepLaunch';
import { projectWorkflowSessionAuthoring, projectWorkflowSessionConfiguration, resolveWorkflowSessionAuthoring } from './workflowSessionAuthoring';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { ActionCompletionOperation } from '@happier-dev/protocol/actions/actionCompletion';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { projectSessionRuntimeIssueMetadataV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import type { SessionLifecycleStateReason } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readAutomaticPoolWorkerAvailabilityWait } from '@/daemon/lifecycle/startingMachinePoolWorkers';
import { rethrowWorkflowSessionStartupFailure, retryWorkflowSessionStartupForCapacity } from './workflowSessionStartupFailure';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isAnotherPersonsMachine } from '@/api/machine/resolveCurrentAccountMachineTarget';
import { canonicalAbsolutePathsEqual } from '@/utils/path/expandHomeDirPath';
import type {
  WorkflowAuthoredProducerRef,
  WorkflowProgressEnvelopeV1,
  WorkflowSessionAuthoringSelection,
  WorkflowStepExecutionSelection,
  WorkflowWorkspaceDescriptorV1,
} from '@happier-dev/protocol/workflows';
import { readAuthoredSessionModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import type { ResolvedRoleV1, SessionAwarenessOriginV1, SessionOwnerModeCatalogV2, SessionRolesV1 } from '@happier-dev/protocol';
import { assertNonEscalatingPermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { workflowApprovalProfileReachesStepV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import {
  classifyWorkflowAbort,
  stopsWorkflowOwnedWork,
  assertWorkflowAdmissionSignal,
  WorkflowRuntimeInterruption,
  type WorkflowStepExecutionResult,
  type WorkflowStepExecutor,
  type WorkflowStepPreparer,
  type WorkflowActionExecutor,
} from './coordinator';
import { withWorkflowRoleInstructions } from './workflowStepInstructions';
import { ActionApprovalRequestCreatedResultSchema, isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readWorkflowActionApprovalSettlement } from './actionApproval';
import { isWorkflowJsonObject } from './workflowValues';
import {
  classifyWorkflowSessionInputResult,
  enqueueWorkflowSessionInput,
  followWorkflowSessionInputContinuation,
  observeWorkflowSessionInputResult,
  WORKFLOW_STEP_STOPPED_WITH_DAEMON,
  readWorkflowStepUsageLimitRecoveryPreference,
  type ReadWorkflowSessionInputContinuation,
  type WorkflowSessionInputObservation,
  workflowRuntimeFailureKind,
  WORKFLOW_INPUT_NOT_SENT,
} from './stepExecution';
import { resolveWorkflowConversationSelection, WorkflowSessionCompositionError, type WorkflowConversationBinding } from './workflowConversation';
export { WorkflowSessionCompositionError } from './workflowConversation';
import type { WorkflowProducerBinding } from './workflowScopeBinding';
import { resolveSessionRuntimeSnapshot, type SessionRuntimeSnapshot } from '@/daemon/sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot';
import { requestInactiveSessionResume } from '@/session/services/requestInactiveSessionResume';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { consumeVerifiedWorkflowSessionAuthorization, findCommittedWorkflowStartupSession, createWorkflowSessionInputStopTargetResolver } from './invocationRecoveryObserver';
import { resolveWorkflowAuthorizedSession } from './authorizedSession';
import { resolveSessionModeOverrideValue } from '@/agent/runtime/permissions/modeFromMetadata';
import type { SessionSpawnNewSelectionV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewSelectionV2';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { createDiscussionActionDeps } from '@/discussions/discussionActionDeps';
import { askBeforeSessionStepInput, describeSessionStepAsk, readHeldSessionStepAsk, resolveWorkflowAskSessionPermission,
  sessionStepAsksFirst, settleSessionStepAsk, workflowTriggerRequiresAsk } from './sessionStepAsk';
import { admitEnrolledStepSessionCalls, isEnrolledRunCredentials } from './enrolledStepSession';
import { canRetainTextlessWorkflowReviewEvidence, needsWorkflowSessionResultMaterialization, projectWorkflowSessionReviewResult, readWorkflowLocatorRepairSessionStep, readWorkflowSessionReviewStep, type WorkflowSessionReviewInput } from './reviewSessionStep';
import { projectDiscussionModelParticipantLaunchV1, type DiscussionModelParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { DiscussionInviteResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import type { WorkflowAcceptedOriginV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { readWorkflowOriginRequester } from './workflowOriginRequester';
import { createWorkflowObservationClock, type WorkflowObservationClock } from './workflowDeadline';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SessionModelSelectionV1Schema } from '@happier-dev/protocol/providers/selection/v1';
import { projectSessionAuthoringTerminalForSpawn } from '@/terminal/runtime/terminalConfig';
import type { createWorkflowHomeOriginInput } from './workflowRunStorageClient';
import type { WorkflowConversationUnavailableDetailsV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import {
  SessionSpawnNewInputV2Schema, projectSessionSpawnNewActionInputV2,
  type SessionSpawnNewActionAuthoringInputV2, type SessionSpawnNewActionInputV2,
} from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { SessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

/**
 * A step may carry an accepted choice. Ambient Run policy applies only to writes into pre-existing Sessions.
 */
function readAdmittedStepApprovalProfileId(
  execution: Pick<WorkflowSessionAuthoringSelection, 'approvalProfileId'>,
  origin: Pick<WorkflowAcceptedOriginV1, 'actionPolicy'> | undefined,
  writesIntoExistingSession: boolean,
): string | null | undefined {
  if (execution.approvalProfileId !== undefined) return execution.approvalProfileId;
  return writesIntoExistingSession && workflowApprovalProfileReachesStepV1(origin?.actionPolicy?.approvalProfileSource ?? 'none', true)
    ? origin?.actionPolicy?.approvalProfileId : undefined;
}

function workflowSessionResumeOptions(
  selection: WorkflowStepExecutionSelection,
  modelSelection = readAuthoredSessionModelSelection(selection),
): NonNullable<Parameters<typeof requestInactiveSessionResume>[0]['incomingOptions']> {
  const terminal = projectSessionAuthoringTerminalForSpawn(selection.terminal);
  return {
    ...(selection.environmentVariables ? { environmentVariables: selection.environmentVariables } : {}),
    ...(selection.providerSessionResume ? { resume: selection.providerSessionResume.providerSessionId } : {}),
    ...(modelSelection ? { modelSelection } : {}),
    ...(selection.profileId ? { profileId: selection.profileId } : {}),
    ...(terminal ? { terminal } : {}),
    ...(selection.windowsRemoteSessionLaunchMode ? { windowsRemoteSessionLaunchMode: selection.windowsRemoteSessionLaunchMode } : {}),
    ...(selection.windowsRemoteSessionConsole ? { windowsRemoteSessionConsole: selection.windowsRemoteSessionConsole } : {}),
    ...(selection.windowsTerminalWindowName ? { windowsTerminalWindowName: selection.windowsTerminalWindowName } : {}),
    ...(selection.acpSessionModeId ? { agentModeId: selection.acpSessionModeId } : {}),
    ...(selection.capabilitySelection ? { capabilitySelection: selection.capabilitySelection } : {}),
    ...(selection.connectedServices ? { connectedServices: selection.connectedServices } : {}),
    ...(selection.transcriptStorage ? { transcriptStorage: selection.transcriptStorage } : {}),
    ...(selection.runtimeDescriptorV1 ? { runtimeDescriptorV1: selection.runtimeDescriptorV1 } : {}),
    ...(selection.sessionConfigOptionOverrides ? { sessionConfigOptionOverrides: selection.sessionConfigOptionOverrides } : {}),
  };
}

type SendHomeOriginInput = ReturnType<typeof createWorkflowHomeOriginInput>;

export type PreparedWorkflowSessionConversation = Readonly<{
  kind: 'workflow_session_conversation';
  existing: WorkflowSessionConversation | null;
  freshSession?: true;
  inputPath?: 'origin_session';
  homeOriginSessionId?: string;
}>;

export type WorkflowSessionConversation = Readonly<{
  sessionId: string;
  machineId: string;
  directory: string;
  projectKey?: string | null;
  agentTarget?: WorkflowSessionAuthoringSelection['agentTarget'];
  runtimeSelection?: WorkflowSessionAuthoringSelection;
  /** Authenticated applied-mode catalog; desired launch intent is not evidence. */
  sessionModes?: SessionOwnerModeCatalogV2;
  /** Authenticated Session role configuration used by scoped trigger admission. */
  sessionRoles?: SessionRolesV1;
  runtimeSnapshot?: Pick<SessionRuntimeSnapshot, 'permissionMode' | 'modelSelection' | 'teamModelSelection'>;
  /** Session-owned creation facts, retained across shared inputs and recovery. */
  origin?: SessionAwarenessOriginV1;
  workDepth?: number;
}>;

/** A fresh managed birth reports its Session id without presenting the Run's directory as its own. */
type MaterializedWorkflowSessionConversation = Omit<WorkflowSessionConversation, 'directory'> & Readonly<{ directory?: string }>;

export type CreateFreshWorkflowSessionConversation = (params: Readonly<{
  selection: Omit<Parameters<WorkflowStepExecutor>[0]['execution'], 'conversation' | 'workspace'>;
  directory?: SessionNonPathDirectoryIntentV1;
  launch?: SessionSpawnNewSelectionV2;
  workspace: WorkflowWorkspaceDescriptorV1;
  sessionStartBaseProvenance?: ActionExecutorContext['sessionStartBaseProvenance'];
  poolWorkerStart?: NonNullable<WorkflowProgressEnvelopeV1['workspace']>['poolWorkerStart'];
  pendingPoolCapacityWait?: WorkflowProgressEnvelopeV1['poolCapacityWait'];
  onPoolCapacityWait?: Parameters<WorkflowStepExecutor>[0]['onPoolCapacityWait'];
  creationKey: string;
  invocationRecordId?: string;
  initialTitle?: string;
  /** The accepted selected Role, never re-resolved from mutable Settings. */
  frozenRole?: ResolvedRoleV1;
  admittedPresetSecretBindingsV1?: ActionExecutorContext['admittedPresetSecretBindingsV1'];
  initialTriggers?: Parameters<WorkflowStepExecutor>[0]['initialTriggers'];
  observationOnly?: boolean;
  retainedStartupOperation?: ActionCompletionOperation;
  restartBeforeSpawn?: true;
  retainedStartupOperationSnapshot?: unknown;
  startupAuthorization?: Parameters<WorkflowStepExecutor>[0]['authorization'];
  origin?: WorkflowAcceptedOriginV1;
  retainedInvitationApproval?: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'action' }>;
  onInvitationApproval?: (execution: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'action' }>) => Promise<void>;
  onStartupObservation?: (operation: ActionOperationSnapshotV1, serverId: string) => Promise<void>;
  /** Explicit empty tool list enforced for tool-free decisionMode steps. */
  tools?: readonly [];
  signal?: AbortSignal;
}> & Pick<Parameters<WorkflowStepExecutor>[0], 'source' | 'sourceKey' | 'frozenChildrenSavedBy' | 'automationCause' | 'workflowApprovalProfileSource' | 'startedBy' | 'startReviewedProfile'>) => Promise<MaterializedWorkflowSessionConversation>;

export type WorkflowRemoteSessionStartup = (request: Readonly<{
  invocationId: string;
  input: SessionSpawnNewActionAuthoringInputV2 & Required<Pick<SessionSpawnNewActionAuthoringInputV2,
    'executionTarget' | 'directory' | 'creationKey'>>;
  context: ActionExecutorContext;
  observationOnly?: boolean;
  retainedOperation?: ActionCompletionOperation;
  retainedOperationSnapshot?: unknown;
  onObservation?: (operation: ActionOperationSnapshotV1) => Promise<void>;
  pendingPoolCapacityWait?: WorkflowProgressEnvelopeV1['poolCapacityWait'];
  automaticStartupAvailabilityWait?: WorkflowProgressEnvelopeV1['poolCapacityWait'];
  waitForPoolCapacity?: (wait: NonNullable<WorkflowProgressEnvelopeV1['poolCapacityWait']>) => Promise<void>;
}>) => Promise<string>;

/** Installed original Session startup custody, never an alternate creator. */
export type WorkflowSessionStartup = (input: Readonly<{
  creationKey: string;
  homeReadConnection?: import('@/api/client/retryHomeOperation').HomeReadConnection;
  request: CreateSpawnedSessionParams;
  retainedOperation?: ActionCompletionOperation;
  retainedOperationSnapshot?: unknown;
  authorization?: Parameters<WorkflowStepExecutor>[0]['authorization'];
  /** Private original Action admission; retained startup observes its existing decision. */
  actionAdmission?: Readonly<{ input: SessionSpawnNewActionInputV2; context: ActionExecutorContext;
    quietReport?: NonNullable<CliActionDepsParams['sessionSpawnBirthContext']>['quietReport'];
    sessionMessageCollect?: NonNullable<CliActionDepsParams['sessionSpawnBirthContext']>['sessionMessageCollect'];
    startSettingsApplied?: NonNullable<CliActionDepsParams['sessionSpawnBirthContext']>['startSettingsApplied'];
    /** Portable definitions retain explicit native authentication as null. */
    connectedServices?: null;
    sessionPlacement?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionPlacementSelectionV1;
    projectFiles?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionProjectFilesV1;
  }>;
  /** Whether the accepted Run's definition has the step with this name. A held Run starts no Session without it. */
  isAcceptedStep?: (creationKey: string) => Promise<WorkflowProgressEnvelopeV1['invocationPath'] | undefined>;
  /** Run-claim-scoped reuse of startup harness and /v1/features; cleared on claim abort. */
  runStartupScope?: WorkflowRunSessionStartupScope;
  /** Per-child-step-admission Account settings reuse (shared within one child step only). */
  stepAccountSettingsScope?: WorkflowStepAccountSettingsScope;
  onObservation?: (operation: ActionOperationSnapshotV1) => Promise<void>;
}>) => Promise<Readonly<{ sessionId: string;
  /** What the start itself answered, such as whether the Session took its first message. */
  started?: Extract<SessionSpawnNewActionResultV1, { type: 'success' }> }>>;

/**
 * Binds workflow fresh-conversation creation to the same target preparation,
 * Agent catalog, Connected Service defaulting, credential/currentness and
 * create-or-rejoin owners as ordinary authored Sessions.
 */
export function createProductionFreshWorkflowSessionConversation(deps: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  /** Portable identity of the same Home as the Session transport profile. */
  serverIdentityId?: string;
  machineId: string;
  /** Accepted Run depth, shared by every retry and recovery. */
  workDepth: number;
  originRunId: string;
  projectWorkspace?: ActionExecutorContext['workflowSessionProjectWorkspace'];
  /** Saved host selection frozen into the accepted Run, separate from its portable definition. */
  sessionPlacement?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionPlacementSelectionV1;
  managedTargetPlacement?: import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2').SessionSpawnNewTargetedAuthoringInputV2['managedTargetPlacement'];
  /** Effective private default frozen in the accepted Run, separate from authored placement. */
  projectFiles?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionProjectFilesV1;
  /** Accepted Session origin, when the Workflow was started under a lead. */
  originSessionId?: string;
  /** That Session's own Agent started the Run. Otherwise its steps' Sessions leave the lead asleep. */
  startedByOriginAgent?: boolean;
  /** Only selected model participants acquire C3 slot ownership. */
  discussionOrigin?: WorkflowAcceptedOriginV1['discussion'];
  /** Frozen Run visibility, not the Workflow's mutable access document. */
  visibleTeamId?: string | null;
  /** Home projects the admitted Team's Session policy on the signed pressed Run read. */
  pressedTeamPolicy?: TeamSessionCreationPolicyV1 | null;
  machineAdmissionTransport: NonNullable<Parameters<typeof enqueueWorkflowSessionInput>[0]['machineAdmissionTransport']>;
  sessionStartup?: WorkflowSessionStartup;
  remoteSessionStartup?: WorkflowRemoteSessionStartup;
  waitForPoolCapacity?: (wait: NonNullable<WorkflowProgressEnvelopeV1['poolCapacityWait']>, signal: AbortSignal) => Promise<void>;
  /** Run-claim-scoped reuse of startup harness and /v1/features; cleared on claim abort. */
  runStartupScope?: WorkflowRunSessionStartupScope;
  /** The Run's canonical Action policy and approval/replay owner. */
  action?: WorkflowActionExecutor;
}>): CreateFreshWorkflowSessionConversation {
  const isCurrentHome = (serverId: string) => serverId === deps.serverId || serverId === deps.serverIdentityId
    || isServerProfileHomeIdentity(deps.serverId, serverId);
  return async ({ selection: authoredSelection, directory: authoredDirectory, launch, workspace, sessionStartBaseProvenance, poolWorkerStart, pendingPoolCapacityWait: retainedPoolCapacityWait, onPoolCapacityWait, creationKey, invocationRecordId, initialTitle, frozenRole, admittedPresetSecretBindingsV1, initialTriggers, observationOnly, retainedStartupOperation, restartBeforeSpawn, retainedStartupOperationSnapshot, startupAuthorization, origin: acceptedOrigin, source, sourceKey, frozenChildrenSavedBy, automationCause, workflowApprovalProfileSource, startedBy, startReviewedProfile, retainedInvitationApproval, onInvitationApproval, onStartupObservation, tools, signal }) => {
    signal?.throwIfAborted();
    const remoteStart = workspace.machineId !== deps.machineId;
    if (remoteStart && (!deps.remoteSessionStartup || !invocationRecordId)) {
      throw new WorkflowSessionCompositionError('target_unavailable');
    }
    if (launch) {
      if (readAgentSessionCloudLaunchV1(launch.configuration)) {
        throw new WorkflowSessionCompositionError('cloud_placement_unsupported');
      }
      if (!await isCurrentHome(launch.executionTarget.serverId) || launch.executionTarget.machineId !== workspace.machineId
        || launch.directory.kind !== 'path'
        || launch.checkoutCreationDraft != null) {
        throw new WorkflowSessionCompositionError('target_unavailable');
      }
      // Participant selection freezes the model recipe. The resolved step workspace
      // owns placement, including generated worktrees; never mutate the frozen input.
      launch = resolveWorkflowSessionLaunch({ launch, selection: authoredSelection, workspace });
    }
    if (launch?.roleId && frozenRole?.roleId !== launch.roleId) {
      throw new WorkflowSessionCompositionError('role_target_unavailable');
    }
    const authoring = resolveWorkflowSessionAuthoring({ authoredSelection, launch, tools });
    const { chosenSelection, sessionChoices, workspaceWrites, launchConfiguration } = authoring;
    assertWorkflowSessionPrimaryTeam(deps.visibleTeamId, sessionChoices.primaryTeamId);
    const teamAccessInput = {
      credentials: deps.credentials,
      serverId: deps.serverId,
      visibleTeamId: deps.visibleTeamId,
      primaryTeamId: sessionChoices.primaryTeamId,
      pressedTeamPolicy: deps.pressedTeamPolicy,
      runStartupScope: deps.runStartupScope,
      signal,
    };
    const stepAccounts = readHeldWorkflowStepAccounts(deps.credentials, chosenSelection);
    const selection = stepAccounts === undefined ? chosenSelection : { ...chosenSelection, connectedServices: stepAccounts };
    const discussionParticipant = deps.discussionOrigin && launch
      ? { discussionId: deps.discussionOrigin.discussion.discussionId, participantSlotId: creationKey }
      : undefined;
    const origin: SessionAwarenessOriginV1 = discussionParticipant
      ? { kind: 'discussion', discussionParticipant } : { kind: 'run_step', runId: deps.originRunId };
    const discussionAction = discussionParticipant ? createDiscussionActionDeps({ credentials: deps.credentials,
      serverId: deps.serverId, serverHttpBaseUrl: resolveServerHttpBaseUrl(), projectParticipantRosterOnly: true }).discussionAction : undefined;
    if (discussionParticipant && deps.discussionOrigin) {
      const sameHome = deps.discussionOrigin.discussion.serverId === deps.serverId
        || await isServerProfileHomeIdentity(deps.serverId, deps.discussionOrigin.discussion.serverId);
      if (!sameHome) throw new WorkflowSessionCompositionError('target_unavailable');
    }
    if (!retainedStartupOperation && (!deps.action || !startupAuthorization || (!remoteStart && !deps.sessionStartup))) {
      throw new WorkflowSessionCompositionError('approval_context_unavailable');
    }
    const buildStartupContext = async (role?: typeof frozenRole): Promise<ActionExecutorContext> => {
      return await deps.action!.buildContext({ runId: deps.originRunId, authorization: startupAuthorization!,
        workDepth: deps.workDepth, workspace, sessionStartup: true, ...(acceptedOrigin ? { origin: acceptedOrigin } : {}),
        ...(source ? { source } : {}), ...(sourceKey ? { sourceKey } : {}), ...(frozenChildrenSavedBy ? { frozenChildrenSavedBy } : {}),
        ...(automationCause ? { automationCause } : {}),
        ...(workflowApprovalProfileSource ? { workflowApprovalProfileSource } : {}),
        startReviewedProfile,
        ...(selection.approvalProfileId === undefined ? {} : { approvalProfileId: selection.approvalProfileId }),
        ...(deps.originSessionId ? { originSessionId: deps.originSessionId } : {}),
        ...(role ? { role } : {}), ...(signal ? { signal } : {}) });
    };
    const reserveDiscussionParticipant = async (context: ActionExecutorContext, actualLaunch: DiscussionModelParticipantLaunchV1) => {
      if (!discussionParticipant) return undefined;
      const actionRequestId = `${creationKey}:discussion.invite`;
      const policy = acceptedOrigin?.actionPolicy;
      const { authenticatedStarterV1, authenticatedStarterPolicySurface, startApprovedByOwner } =
        context.actionCaller?.kind === 'workflowRun' ? context.actionCaller : {};
      const actionContext = { ...context,
        ...(policy?.actionsSettings ? { actionsSettings: policy.actionsSettings } : {}),
        authority: 'account_automation' as const,
        actionRequestId, actionCaller: { kind: 'workflowRun' as const,
        runId: deps.originRunId, authorization: startupAuthorization!,
        ...(authenticatedStarterV1 ? { authenticatedStarterV1 } : {}),
        discussionModelReservation: {
          ...discussionParticipant, ...(policy?.surface ? { policySurface: policy.surface } : {}),
        } } };
      const input = { discussionId: discussionParticipant.discussionId,
        participant: { kind: 'model', participantSlotId: creationKey, launch: projectNativeJsonValueForTransport(actualLaunch) } };
      const execute = async (actionId: 'discussion.invite' | 'approval.request.get', input: unknown,
        invocationContext: ActionExecutorContext = actionContext) => {
        const prepared = await deps.action!.executor.prepare(actionId, input, invocationContext);
        return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
      };
      const settleApproval = async (execution: NonNullable<typeof retainedInvitationApproval>) => {
        const settled = await readWorkflowActionApprovalSettlement({ runId: deps.originRunId, execution,
          read: async artifactId => { const observed = await execute('approval.request.get', { artifactId });
            return observed.ok ? observed.result : null; } });
        const participant = settled?.kind === 'completed' && isWorkflowJsonObject(settled.result)
          ? settled.result.modelParticipant : undefined;
        // The exact Run's public receipt can confirm a sealed invitation without carrying its private launch.
        const launchWithheld = isWorkflowJsonObject(participant) && !('launch' in participant);
        if (deps.action?.observeApproval
          && (launchWithheld || settled?.kind === 'unresolved' && settled.code === 'approval_required')) {
          const approval = ActionApprovalRequestCreatedResultSchema.parse(execution.output);
          const observed = await deps.action.observeApproval({ artifactId: approval.artifactId, actionRequestId, actionId: 'discussion.invite',
            ...(startupAuthorization ? { authorization: startupAuthorization } : {}), signal: signal ?? new AbortController().signal });
          if (!observed.ok) throw new WorkflowSessionCompositionError(observed.errorCode);
          return observed.result;
        }
        if (settled?.kind === 'completed') return settled.result;
        throw new WorkflowSessionCompositionError(settled?.code ?? 'approval_unavailable');
      };
      let result: unknown;
      if (retainedInvitationApproval) {
        if (retainedInvitationApproval.actionRequestId !== actionRequestId
          || createCanonicalJsonSigningInput(retainedInvitationApproval.input) !== createCanonicalJsonSigningInput(input)) {
          throw new WorkflowSessionCompositionError('approval_unavailable');
        }
        result = await settleApproval(retainedInvitationApproval);
      } else {
        const invoked = await execute('discussion.invite', input, { ...actionContext, actionCaller: {
          ...actionContext.actionCaller,
          ...(authenticatedStarterPolicySurface ? { authenticatedStarterPolicySurface } : {}),
          ...(startApprovedByOwner ? { startApprovedByOwner } : {}),
        } });
        if (!invoked.ok) throw new WorkflowSessionCompositionError(invoked.errorCode);
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(invoked.result);
        if (approval.success) {
          if (approval.data.actionId !== 'discussion.invite') throw new WorkflowSessionCompositionError('invalid_action_output');
          const execution = { kind: 'action' as const, actionId: 'discussion.invite', actionRequestId,
            localInputId: creationKey, input, output: approval.data };
          await onInvitationApproval?.(execution);
          if (deps.action?.observeApproval) {
            const observed = await deps.action.observeApproval({ artifactId: approval.data.artifactId, actionRequestId,
              ...(startupAuthorization ? { authorization: startupAuthorization } : {}), signal: signal ?? new AbortController().signal });
            if (!observed.ok) throw new WorkflowSessionCompositionError(observed.errorCode);
            result = observed.result;
          } else {
            result = await settleApproval(execution);
          }
        } else result = invoked.result;
      }
      const reserved = DiscussionInviteResultV1Schema.safeParse(result);
      if (!reserved.success || reserved.data.discussionId !== discussionParticipant.discussionId
        || reserved.data.modelParticipant?.participant.participantSlotId !== creationKey) {
        throw new WorkflowSessionCompositionError(result && typeof result === 'object' && 'errorCode' in result
          && typeof result.errorCode === 'string' ? result.errorCode : 'discussion_subject_ineligible');
      }
      // An uncertain retry preserves a person's intervening policy decision;
      // reservation must never silently switch reads-only back to speaking.
      if (reserved.data.modelParticipant.answerPolicy !== 'when_addressed') {
        throw new WorkflowSessionCompositionError('discussion_answer_policy_denied');
      }
      signal?.throwIfAborted();
      const { launchReservation, launch: admittedLaunch } = reserved.data.modelParticipant;
      return { context: { ...actionContext, reservedDiscussionParticipantLaunch: launchReservation ?? admittedLaunch },
        launch: launchReservation?.reserved ?? admittedLaunch };
    };
    const confirmDiscussionBinding = async (sessionId: string) => {
      if (!discussionParticipant || !discussionAction) return;
      const result = await discussionAction({ actionId: 'discussion.participants.list',
        input: { discussionId: discussionParticipant.discussionId },
        context: { serverId: deps.serverId, surface: 'api', authority: 'account_automation' },
        ...(signal ? { signal } : {}),
      });
      const roster = DiscussionParticipantsListResponseV1Schema.safeParse(result);
      const participant = roster.success && roster.data.discussionId === discussionParticipant.discussionId
        ? roster.data.participants.find(row => row.participant.kind === 'model'
          && row.participant.participantSlotId === discussionParticipant.participantSlotId) : undefined;
      if (!participant || !('sessionId' in participant) || participant.sessionId !== sessionId) {
        throw new WorkflowSessionCompositionError('discussion_subject_ineligible');
      }
      if (participant.answerPolicy !== 'when_addressed') throw new WorkflowSessionCompositionError('discussion_answer_policy_denied');
      signal?.throwIfAborted();
    };
    // A Run-wide selection wait can outlive the daemon that recorded it.
    // Once a workspace is chosen, only its own blockers belong to startup.
    const pendingPoolCapacityWait = retainedPoolCapacityWait?.blockers.every(blocker => blocker.machineId === workspace.machineId)
      ? retainedPoolCapacityWait : undefined;
    const observePoolCapacity = deps.waitForPoolCapacity;
    const waitForPoolCapacity = poolWorkerStart && onPoolCapacityWait && observePoolCapacity && signal
      ? async (wait: NonNullable<WorkflowProgressEnvelopeV1['poolCapacityWait']>) => {
        if (wait.poolId !== poolWorkerStart.poolId || wait.blockers.some(blocker => blocker.machineId !== workspace.machineId)) {
          throw new WorkflowSessionCompositionError('workspace_conflict');
        }
        await onPoolCapacityWait(wait, () => observePoolCapacity(wait, signal));
      } : undefined;
    if (remoteStart) {
      // The receiver opens its own Run and resolves its own startup policy and secrets.
      const serverId = deps.serverIdentityId ?? deps.serverId;
      const input = {
        executionTarget: { serverId, machineId: workspace.machineId },
        directory: launch?.directory ?? authoredDirectory ?? { kind: 'path' as const, path: workspace.directory },
        creationKey: SessionCreationKeyV1Schema.parse(creationKey),
        ...(selection.agentTarget ? { agentTarget: selection.agentTarget } : {}),
        ...(initialTitle && !sessionChoices.title ? { title: initialTitle } : {}),
      };
      let discussionReservation: Awaited<ReturnType<typeof reserveDiscussionParticipant>>;
      if (discussionParticipant && launch && !retainedStartupOperation && !observationOnly) {
        const teamAccess = await resolveWorkflowSessionTeamAccess(teamAccessInput);
        const configuration = projectWorkflowSessionConfiguration(authoring);
        const authoredSpawnInput = SessionSpawnNewInputV2Schema.parse({
          ...launch, ...sessionChoices, ...projectWorkflowSessionAuthoring(chosenSelection), ...input, ...teamAccess,
          ...(configuration ? { configuration } : {}),
          ...(chosenSelection.acpSessionModeId ? { agentModeId: chosenSelection.acpSessionModeId } : {}),
          ...(frozenRole ? { roleId: frozenRole.roleId } : {}),
        });
        discussionReservation = await reserveDiscussionParticipant(
          await buildStartupContext(frozenRole), projectDiscussionModelParticipantLaunchV1(authoredSpawnInput));
      }
      const context: ActionExecutorContext = {
        surface: 'agent', authority: 'account_automation', serverId,
        ...(discussionReservation ? { reservedDiscussionParticipantLaunch: discussionReservation.context.reservedDiscussionParticipantLaunch } : {}),
        executionRunWorkflowRunId: deps.originRunId, actionRequestId: creationKey,
        ...(startupAuthorization ? { actionCaller: {
          kind: 'workflowRun', runId: deps.originRunId, authorization: startupAuthorization,
        } } : {}),
        ...(signal ? { signal } : {}),
      };
      const sessionId = await deps.remoteSessionStartup!({ invocationId: invocationRecordId!, context,
        input,
        ...(observationOnly ? { observationOnly } : {}),
        ...(retainedStartupOperation ? { retainedOperation: retainedStartupOperation, retainedOperationSnapshot: retainedStartupOperationSnapshot } : {}),
        ...(onStartupObservation ? { onObservation: operation => onStartupObservation(operation, serverId) } : {}),
        ...(waitForPoolCapacity ? { pendingPoolCapacityWait, waitForPoolCapacity,
          automaticStartupAvailabilityWait: readAutomaticPoolWorkerAvailabilityWait(poolWorkerStart, workspace.machineId),
        } : {}),
      });
      await confirmDiscussionBinding(sessionId);
      return { sessionId, machineId: workspace.machineId, directory: workspace.directory, origin, workDepth: deps.workDepth + 1 };
    }
    const discoverLocalStartup = () => findCommittedWorkflowStartupSession({ credentials: deps.credentials,
      serverId: deps.serverId, machineId: deps.machineId, runId: deps.originRunId, creationKey,
      ...(signal ? { signal } : {}) }).catch(() => {
      signal?.throwIfAborted();
      throw new WorkflowSessionCompositionError('workflow_startup_discovery_unavailable');
    });
    let localResumeOnly = observationOnly;
    if (restartBeforeSpawn) {
      const sessionId = await discoverLocalStartup();
      if (sessionId) {
        await confirmDiscussionBinding(sessionId);
        return { sessionId, machineId: deps.machineId, directory: workspace.directory, origin, workDepth: deps.workDepth + 1 };
      }
      if (pendingPoolCapacityWait && waitForPoolCapacity) await waitForPoolCapacity(pendingPoolCapacityWait);
      localResumeOnly = false;
    } else if (retainedStartupOperation) {
      const sessionStartup = deps.sessionStartup;
      if (!sessionStartup) throw new WorkflowSessionCompositionError('workflow_session_startup_observation_unavailable');
      const sessionId = await retryWorkflowSessionStartupForCapacity(async retry => {
        // After the observed refusal and capacity wait, use the admitted launch below.
        if (retry) return undefined;
        try {
          const created = await sessionStartup({ creationKey, retainedOperation: retainedStartupOperation,
            retainedOperationSnapshot: retainedStartupOperationSnapshot,
            ...(startupAuthorization ? { authorization: startupAuthorization } : {}),
            request: { credentials: deps.credentials, serverId: deps.serverId, machineId: deps.machineId,
              directory: workspace.directory, spawnNonce: creationKey, ...(signal ? { signal } : {}) },
            ...(onStartupObservation ? { onObservation: operation => onStartupObservation(operation, deps.serverId) } : {}) });
          return created.sessionId;
        } catch (error) {
          if (!(error instanceof WorkflowSessionCompositionError) || error.code !== 'workflow_startup_owner_absent') throw error;
          const recovered = await discoverLocalStartup();
          if (!recovered) throw error;
          return recovered;
        }
      }, waitForPoolCapacity);
      if (sessionId) {
        await confirmDiscussionBinding(sessionId);
        return { sessionId, machineId: deps.machineId, directory: workspace.directory, origin, workDepth: deps.workDepth + 1 };
      }
      localResumeOnly = false;
    } else if (pendingPoolCapacityWait && waitForPoolCapacity) {
      const sessionId = await discoverLocalStartup();
      if (sessionId) {
        await confirmDiscussionBinding(sessionId);
        return { sessionId, machineId: deps.machineId, directory: workspace.directory, origin, workDepth: deps.workDepth + 1 };
      }
      await waitForPoolCapacity(pendingPoolCapacityWait);
      localResumeOnly = false;
    }
    // The plugin list may have failed when the daemon started. A cold computer can read it only now, while it holds the Run.
    if (selection.agentTarget) await readAdmittedAgentCatalogSnapshotForRequest({
      pluginId: selection.agentTarget.identity.pluginId, ...(signal ? { signal } : {}) });
    const resolvedAgent = selection.agentTarget
      ? resolveSessionCreationAgentTarget(selection.agentTarget)
      : null;
    if (!resolvedAgent) throw new WorkflowSessionCompositionError('target_unavailable', 'target_unavailable',
      undefined, undefined, undefined,
      readActionFailureCauseV1({ phase: 'session.agent_target', errorClass: 'Error', errorCode: 'agent_contribution_unavailable', httpStatus: null }));
    // The Workflow workspace owner has already realized the checkout. Session
    // target preparation and unset defaults belong to the admitted spawn below.
    const connectedServices = selection.connectedServices;
    const terminal = projectSessionAuthoringTerminalForSpawn(selection.terminal);
    const permissionMode = selection.permissionMode
      ? parsePermissionIntentAlias(selection.permissionMode)
      : null;
    if (selection.permissionMode && !permissionMode) {
      throw new WorkflowSessionCompositionError('target_unavailable');
    }
    const authoredModel = readAuthoredSessionModelSelection({
      agentTarget: selection.agentTarget, modelSelection: selection.modelSelection,
      teamCredentialBindings: sessionChoices.teamCredentialBindings,
    });
    const stepAccountSettingsScope = createWorkflowStepAccountSettingsScope();
    const [teamAccess, resolvedOriginSessionRoles, startupContext] = await Promise.all([
      resolveWorkflowSessionTeamAccess(teamAccessInput),
      deps.originSessionId
        ? resolveScopedWorkflowOriginSessionRoles({
            credentials: deps.credentials,
            serverId: deps.serverId,
            originSessionId: deps.originSessionId,
            resolvedAgentBackendTarget: resolvedAgent.backendTarget,
            ...(authoredModel ? { authoredModelId: authoredModel.ref.modelId } : {}),
            permissionMode,
            ...(frozenRole ? { frozenRole } : {}),
            runStartupScope: deps.runStartupScope,
            stepAccountSettingsScope,
            ...(signal ? { signal } : {}),
          })
        : undefined,
      buildStartupContext(discussionParticipant ? undefined : frozenRole),
    ]);
    let initialSessionRolesV1: SessionRolesV1 | undefined = resolvedOriginSessionRoles;
    if (frozenRole) initialSessionRolesV1 = { ...(initialSessionRolesV1 ?? {
      overrides: {}, sessionRoles: { [frozenRole.roleId]: frozenRole }, notes: '',
    }), roleId: frozenRole.roleId };
    const approvalProfileId = selection.approvalProfileId;
    signal?.throwIfAborted();
    const directory: SessionDirectoryIntentV1 = authoredDirectory ?? { kind: 'path', path: workspace.directory };
    const request: CreateSpawnedSessionParams = {
      credentials: deps.credentials,
      serverId: deps.serverId,
      machineId: deps.machineId,
      directory: workspace.directory,
      approvedNewDirectoryCreation: false,
      spawnNonce: creationKey,
      ...(poolWorkerStart ? { poolWorkerStart } : {}),
      ...(localResumeOnly ? { resumeOnly: true } : {}),
      ...(discussionParticipant ? { originKind: 'discussion', discussionParticipant }
        : { originKind: 'run_step', originRunId: deps.originRunId,
          ...(deps.originSessionId ? { originSessionId: deps.originSessionId,
            // Home narrows this fresh step's Follow to its origin after resolving any omitted Account choice.
            manager: { sessionId: deps.originSessionId,
              ...(deps.startedByOriginAgent ? {} : { policy: { preset: 'quiet' as const } }) } } : {}) }),
      ...teamAccess,
      ...(sessionChoices.organizationPlacement ? { organizationPlacement: sessionChoices.organizationPlacement } : {}),
      ...(launch?.placementOrigin ? { placementOrigin: launch.placementOrigin } : {}),
      ...(sessionChoices.secretReferenceOverlay ? { secretReferenceOverlay: sessionChoices.secretReferenceOverlay } : {}),
      ...(sessionChoices.memoryEnabled !== undefined ? { memoryEnabled: sessionChoices.memoryEnabled } : {}),
      workDepth: deps.workDepth + 1,
      ...(initialSessionRolesV1 ? { initialSessionRolesV1 } : {}),
      ...(sessionChoices.title ? { initialTitle: sessionChoices.title } : initialTitle ? { initialTitle } : {}),
      backendTarget: resolvedAgent.backendTarget,
      agentTarget: selection.agentTarget ?? undefined,
      ...(selection.modelSelection ? { modelSelection: selection.modelSelection } : {}),
      ...(selection.profileId ? { profileId: selection.profileId } : {}),
      ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
      ...(selection.environmentVariables ? { environmentVariables: selection.environmentVariables } : {}),
      ...(selection.providerSessionResume ? { resume: selection.providerSessionResume.providerSessionId } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(workspaceWrites !== undefined ? { workspaceWrites } : {}),
      ...(selection.allowedTools !== undefined ? { allowedTools: selection.allowedTools } : {}),
      ...(selection.unlistedTools !== undefined ? { unlistedTools: selection.unlistedTools } : {}),
      ...(selection.permissionModeUpdatedAt === undefined ? {} : { permissionModeUpdatedAt: selection.permissionModeUpdatedAt }),
      ...(selection.acpSessionModeId ? { agentModeId: selection.acpSessionModeId } : {}),
      ...(launchConfiguration ? { agentModeUpdatedAt: launchConfiguration.mode.updatedAtMs } : {}),
      ...(selection.sessionConfigOptionOverrides
        ? { sessionConfigOptionOverrides: selection.sessionConfigOptionOverrides }
        : {}),
      ...(selection.connectedServices
        ? { connectedServices: selection.connectedServices }
        : {}),
      ...(sessionChoices.teamCredentialBindings !== undefined
        ? { teamCredentialBindings: sessionChoices.teamCredentialBindings } : {}),
      ...(selection.capabilitySelection ? { capabilitySelection: selection.capabilitySelection } : {}),
      ...(selection.transcriptStorage ? { transcriptStorage: selection.transcriptStorage } : {}),
      ...(terminal && Object.keys(terminal).length > 0 ? { terminal } : {}),
      ...(selection.runtimeDescriptorV1 ? { runtimeDescriptorV1: selection.runtimeDescriptorV1 } : {}),
      ...(deps.managedTargetPlacement ? { managedTargetPlacement: deps.managedTargetPlacement } : {}),
      machineAdmissionTransport: deps.machineAdmissionTransport,
      ...(signal ? { signal } : {}),
    };
    const configuration = projectWorkflowSessionConfiguration(authoring) ?? null;
    const correspondence = buildSessionCreationCorrespondence({
      identity: { sessionCreationTag: deriveWorkflowSessionCreationTag(deps.serverId, deps.originRunId, creationKey) },
      recipe: { execution: { machineId: deps.machineId, directory },
        ...(request.managedTargetPlacement ? { managedTargetPlacement: request.managedTargetPlacement } : {}),
        organization: request.organizationPlacement ?? { folderId: null, tagIds: [] }, agentTarget: selection.agentTarget!,
        modelSelection: request.modelSelection ?? null, profileId: request.profileId ?? null,
        ...(request.approvalProfileId === undefined ? {} : { approvalProfileId: request.approvalProfileId }),
        ...(request.memoryEnabled !== undefined ? { memoryEnabled: request.memoryEnabled } : {}),
        requestedPermissionMode: permissionMode ?? null, agentModeId: request.agentModeId ?? null, configuration,
        ...(admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1 } : {}),
        ...(selection.initialToolCalls !== undefined ? { initialToolCalls: selection.initialToolCalls } : {}),
        ...(selection.codingPromptBehaviorOverrides !== undefined ? { codingPromptBehaviorOverrides: selection.codingPromptBehaviorOverrides } : {}),
        connectedServices: connectedServices ?? null, capabilitySelection: request.capabilitySelection ?? null,
        transcriptStorage: request.transcriptStorage ?? null, terminal: selection.terminal ?? null,
        ...(discussionParticipant ? { discussionParticipant } : {}),
        ...(request.allowedTools !== undefined ? { allowedTools: request.allowedTools } : {}),
        ...(request.unlistedTools !== undefined ? { unlistedTools: request.unlistedTools } : {}),
        ...(request.agentSessionStartupInstructionsV1 ? { agentSessionStartupInstructionsMarkerV1: {
          v: request.agentSessionStartupInstructionsV1.v, id: request.agentSessionStartupInstructionsV1.id,
          revision: request.agentSessionStartupInstructionsV1.revision,
        } } : {}),
      },
    });
    const creationRequest = { ...request, sessionCreationTag: correspondence.sessionCreationTag,
      sessionCreationCorrespondence: correspondence };
    let placement = deps.sessionPlacement;
    // Only an explicit Machine clone signals an opened repository here. An unresolved Preset
    // clone can also have effective files 'none', and keeps its original Session placement.
    if (deps.projectFiles?.kind === 'none' && placement && placement.kind !== 'in_place'
      && (placement.projectFiles?.kind === 'copy_once'
        || (placement.kind === 'machine' && placement.projectFiles?.kind === 'git_clone' && placement.projectFiles.source !== undefined)
        || (placement.projectFiles === undefined && placement.projectFilesSource))) {
      placement = { kind: 'machine', target: { serverId: deps.serverId, machineId: deps.machineId } };
    } else if (placement?.kind === 'machine' && await isCurrentHome(placement.target.serverId)) {
      // The saved placement may name this Home by its portable id. Bind it to the
      // same alias as the execution target; another Home stays named and is refused.
      const source = placement.projectFilesSource;
      placement = {
        ...placement,
        target: { ...placement.target, serverId: deps.serverId },
        ...(source && 'target' in source && await isCurrentHome(source.target.serverId)
          ? { projectFilesSource: { ...source, target: { ...source.target, serverId: deps.serverId } } } : {}),
      };
    }
    const authoredSpawnInput = SessionSpawnNewInputV2Schema.parse({
      ...projectWorkflowSessionAuthoring(selection),
      ...launch,
      ...(request.memoryEnabled !== undefined ? { memoryEnabled: request.memoryEnabled } : {}),
      ...(initialTriggers?.length ? { initialTriggers } : {}),
      ...(request.allowedTools !== undefined ? { allowedTools: request.allowedTools } : {}),
      ...(request.unlistedTools !== undefined ? { unlistedTools: request.unlistedTools } : {}),
      ...(selection.projectContext ? { projectContext: selection.projectContext } : {}),
      executionTarget: { serverId: deps.serverId, machineId: deps.machineId },
      directory, creationKey, agentTarget: selection.agentTarget,
      ...(poolWorkerStart ? { poolWorkerStart } : {}),
      ...(deps.managedTargetPlacement ? { managedTargetPlacement: deps.managedTargetPlacement } : {}),
      ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
      ...(request.agentModeId ? { agentModeId: request.agentModeId } : {}),
      ...(configuration ? { configuration } : {}),
      ...(request.connectedServices ? { connectedServices: request.connectedServices } : {}),
      ...(request.teamCredentialBindings ? { teamCredentialBindings: request.teamCredentialBindings } : {}),
      ...(request.environmentVariables ? { environmentVariables: request.environmentVariables } : {}),
      ...(request.initialTitle ? { title: request.initialTitle } : {}),
      ...(request.initialAccess ? { initialAccess: request.initialAccess } : {}),
      ...(request.primaryTeamId !== undefined ? { primaryTeamId: request.primaryTeamId } : {}),
      ...(request.manager ? { manager: request.manager } : {}),
      ...(discussionParticipant ? { discussionParticipant } : {}),
      ...(request.organizationPlacement ? { organizationPlacement: request.organizationPlacement } : {}),
    });
    const discussionReservation = discussionParticipant
      ? await reserveDiscussionParticipant(startupContext, projectDiscussionModelParticipantLaunchV1(authoredSpawnInput))
      : undefined;
    const actionAdmission = { context: { ...(discussionReservation?.context ?? startupContext),
      ...(selection.profileId && authoredSelection.profileId === selection.profileId && authoredSelection.profileRevision
        ? { admittedWorkflowSessionPreset: { profileId: selection.profileId, revision: authoredSelection.profileRevision } } : {}),
      ...(sessionStartBaseProvenance ? { sessionStartBaseProvenance } : {}),
      ...(deps.projectWorkspace ? { workflowSessionProjectWorkspace: deps.projectWorkspace } : {}),
      ...projectWorkflowSessionStartApprovalDefaults({ context: startupContext, approvalProfileId, automationCause, startedBy }),
      ...(deps.serverIdentityId ? { serverIdentityId: deps.serverIdentityId } : {}),
      ...(admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1 } : {}),
    },
      ...(selection.connectedServices === null ? { connectedServices: null } : {}),
      ...(placement ? { sessionPlacement: placement } : {}),
      ...(deps.projectFiles ? { projectFiles: deps.projectFiles } : {}),
      input: projectSessionSpawnNewActionInputV2(authoredSpawnInput) };
    logger.infoFile('[WORKFLOW] Run phase', { event: 'workflow_run_phase', runId: deps.originRunId,
      phase: 'session_spawn_start', timestamp: new Date().toISOString() });
    const created = await retryWorkflowSessionStartupForCapacity(retry => deps.sessionStartup!({ creationKey,
      request: { ...creationRequest, ...(retry ? { resumeOnly: false } : {}),
        ...(discussionReservation ? { discussionParticipantLaunch: discussionReservation.launch } : {}) },
      authorization: startupAuthorization!, actionAdmission: {
        ...actionAdmission,
        ...(selection.helperQuietReport ? { quietReport: 'status' in selection.helperQuietReport
          ? selection.helperQuietReport : { status: 'available', ...selection.helperQuietReport } } : {}),
        sessionMessageCollect: selection.sessionMessageCollect ?? null,
        startSettingsApplied: selection.startSettingsApplied,
      },
      ...(deps.runStartupScope ? { runStartupScope: deps.runStartupScope } : {}),
      stepAccountSettingsScope,
      ...(onStartupObservation ? { onObservation: operation => onStartupObservation(operation, deps.serverId) } : {}) })
      .catch((error: unknown) => rethrowWorkflowSessionStartupFailure(
        error, createSessionCreationSpawnNonce(correspondence.sessionCreationTag),
      )), waitForPoolCapacity);
    signal?.throwIfAborted();
    await confirmDiscussionBinding(created.sessionId);
    return { sessionId: created.sessionId, machineId: deps.machineId,
      ...(directory.kind === 'path' ? { directory: directory.path } : {}), origin, workDepth: deps.workDepth + 1 };
  };
}

/** One refusal/log owner for the compatibility checker and authenticated reuse readers. */
export function workflowConversationUnavailable(
  reason: WorkflowConversationUnavailableDetailsV1['reason'],
  expected: WorkflowConversationUnavailableDetailsV1['expected'] = { kind: 'available' },
  observed: WorkflowConversationUnavailableDetailsV1['observed'] = { kind: 'unavailable' },
  code = 'workflow_conversation_unavailable',
): WorkflowSessionCompositionError {
  return new WorkflowSessionCompositionError(code, code, { code: 'workflow_conversation_unavailable', reason, expected, observed });
}

function workflowConversationFailure(...args: Parameters<typeof workflowConversationUnavailable>): Extract<WorkflowStepExecutionResult, { kind: 'failed' }> {
  const refusal = workflowConversationUnavailable(...args);
  return { kind: 'failed', code: refusal.code, reasonDetails: refusal.details };
}

let cachedReviewModelOutputJsonSchema: ReturnType<typeof zodSchemaToJsonSchemaObject> | undefined;
let cachedTryItModelOutputJsonSchema: ReturnType<typeof zodSchemaToJsonSchemaObject> | undefined;
function getReviewModelOutputJsonSchema(tryIt: boolean) {
  if (tryIt) return cachedTryItModelOutputJsonSchema ??= zodSchemaToJsonSchemaObject(ReviewTryItModelOutputV1Schema);
  cachedReviewModelOutputJsonSchema ??= zodSchemaToJsonSchemaObject(ReviewModelOutputV1Schema);
  return cachedReviewModelOutputJsonSchema;
}

function resolveWorkflowTryItViews(
  review: ReturnType<typeof readWorkflowSessionReviewStep>,
  invocationRecordId: string | undefined,
) {
  if (!review?.tryIt || !invocationRecordId) return undefined;
  return review.tryIt.targets.map(target => ({
    ...target, viewId: reviewTryItViewIdV1(review.prepared.reviewRound, review.reviewerId, target.targetId, invocationRecordId),
    ...(target.viewport ? { emulation: browserViewportEmulationForSizeV1(target.viewport) } : {}),
  }));
}

type WorkflowSessionStepPromptInput = Readonly<{
  input: Pick<Parameters<WorkflowStepExecutor>[0]['input'], 'text' | 'renderedText'> &
    Partial<Pick<Parameters<WorkflowStepExecutor>[0]['input'], 'values'>>;
  result: Parameters<WorkflowStepExecutor>[0]['step']['result'];
  decisionMode?: Parameters<WorkflowStepExecutor>[0]['step']['decisionMode'];
  roleInstructions?: string;
  invocationRecordId?: string;
}>;

export function renderWorkflowSessionStepInput(params: WorkflowSessionStepPromptInput): string {
  const review = readWorkflowSessionReviewStep({ values: params.input.values ?? [] });
  return renderSessionStepPrompt(params, review, resolveWorkflowTryItViews(review, params.invocationRecordId));
}

const EXPLORE_APP_GUIDANCE = `

Go through the whole app and find each distinct feature. As soon as you finish one, call session.update.post with a short summary and one appFeature, then go on with the next: ${JSON.stringify({
  summary: 'Found: Filter invoices', appFeature: {
    page: { name: 'filter-invoices', title: 'Filter invoices', way: ['Open Invoices', 'Choose Open'], worksWhen: 'Only open invoices are listed', tests: [] },
    evidence: { requestId: '<automationRequestId of a successful action on the feature>', targetId: '<targetId>' },
    picture: { kind: 'request', requestId: '<automationRequestId>', crop: { x: 0, y: 0, width: 1280, height: 800 } },
  } })}
Keep name lower-case with hyphens and use it as scenarioId in the final report, with the same request IDs in its steps. To correct a feature, post it again under the same name. The crop in the example is the whole page: replace it with just the part that shows the feature, 16:10, in pixels of the page as it was shown, so that its words stay readable in a small picture. Leave picture out if it would show private or sensitive data. For a feature you can't reach, post its page with an empty way and a concrete notReached reason, without worksWhen and picture. Posting features never replaces the final report.`;

const TRY_IT_AUTOMATION_FIELDS = { v: 1, automationRequestId: '<new ID>', browserSessionId: '<this Session ID>', viewId: '<viewId>', navigationGeneration: 0,
  requestedBy: 'agent', requesterRef: { kind: 'session', id: '<this Session ID>' }, actionKind: 'snapshot', timeoutMs: 30_000 };

type TryItBrowserTarget = Readonly<{
  viewId: string;
  targetId: string;
  url: string;
  profileId?: string;
  emulation?: BrowserViewportEmulationV1;
}>;

/** The host supplies the exact Browser address and request fields for the assigned views. */
function describeTryItViewCalls(target: TryItBrowserTarget, recording: boolean): readonly string[] {
  const view = { browserSessionId: '<this Session ID>', viewId: target.viewId };
  const profile = target.profileId === undefined ? {} : { profileId: target.profileId };
  const open = `- ${JSON.stringify(target.targetId)}, open: ${BROWSER_VIEW_OPEN_ACTION_ID_V1} ${JSON.stringify({
    ...view, commandId: `open-${target.viewId}`, kind: 'openView', platform: 'web', engineOverride: 'managed',
    ...profile, target: { kind: 'externalUrl', targetId: target.targetId, url: target.url },
    ...(recording && target.emulation ? { emulation: target.emulation } : {}),
  })}`;
  if (recording) {
    return [
      open,
      `- ${JSON.stringify(target.targetId)}, record before the first step: ${BROWSER_RECORDING_ACTION_IDS_V1.start} ${JSON.stringify({ ...view, ...profile,
        targetKind: 'externalUrl', adapterKind: 'chromiumSidecar', renderEngineKind: 'streamedSurface', captureKind: 'cdpScreencast',
        fidelity: 'cdp', navigationGeneration: 0, mimeType: 'video/mp4', retentionClass: 'preSend' })}`,
      `- ${JSON.stringify(target.targetId)}, after its last step: ${BROWSER_RECORDING_ACTION_IDS_V1.stop} ${JSON.stringify({
        recordingId: '<recordingId from the start>', expectedView: view, navigationGenerationEnd: 0 })}`,
    ];
  }
  const size = target.emulation ? [`- ${JSON.stringify(target.targetId)}, size: ${BROWSER_VIEW_SET_VIEWPORT_ACTION_ID_V1} ${JSON.stringify({
    ...view, commandId: `size-${target.viewId}`, kind: 'setViewport', emulation: target.emulation,
  })}`] : [];
  const fields = { ...TRY_IT_AUTOMATION_FIELDS, viewId: target.viewId };
  return [
    open,
    `- ${JSON.stringify(target.targetId)}, snapshot: browser.automation.snapshot ${JSON.stringify({ ...fields, payload: {} })}`,
    ...size,
    `- ${JSON.stringify(target.targetId)}, prove the replacement after replay: ${BROWSER_AUTOMATION_CHECK_ACTION_ID_V1} ${JSON.stringify({
      ...fields, actionKind: 'check', payload: { locator: '<replacement locator>', expect: { kind: 'count', value: 1 } },
    })}`,
  ];
}

function renderSessionStepPrompt(
  params: WorkflowSessionStepPromptInput,
  review: ReturnType<typeof readWorkflowSessionReviewStep>,
  targets: ReturnType<typeof resolveWorkflowTryItViews>,
  repairTargets?: readonly TryItBrowserTarget[],
): string {
  const tryIt = review?.tryIt;
  const viewInstruction = targets ? `Try only these targets in this Session's Browser: ${JSON.stringify(targets)}.` : undefined;
  // Retry inherits the prior input. Only the prompt naming this invocation's views is reusable.
  const frozen = params.input.renderedText;
  if (frozen !== undefined && (!viewInstruction || frozen.split('\n').includes(viewInstruction))) return frozen;
  const effectiveResult = resolveWorkflowStepResultContractV1({
    result: params.result,
    ...(params.decisionMode !== undefined ? { decisionMode: params.decisionMode } : {}),
  });
  const instruction = buildExecutionRunResultContractPrompt(review
    ? { kind: 'json', schema: getReviewModelOutputJsonSchema(Boolean(tryIt)) }
    : effectiveResult);
  const task = review?.tryItRetry
    ? `${params.input.text}

Try only these expectations on this retry. This list overrides any earlier list of what to try. Keep the person's other test instructions. Keep each scenarioId, targetId, row and stepId in the report. An entry with a reason and no steps is a first try of that feature on that target. Report the steps you try there under that scenarioId and targetId: ${JSON.stringify(review.tryItRetry)}`
    : params.input.text;
  const featureGuidance = review?.tryItRetry ? '' : tryIt?.exploreApp ? EXPLORE_APP_GUIDANCE : tryIt?.chosenFeatures?.length
    ? `\n\nTry these chosen features. Use each name without .md as scenarioId in the report: ${JSON.stringify(tryIt.chosenFeatures)}.`
    : review?.chooseFeatures
      ? '\n\nBefore the first Browser step, check if this project has feature pages under .happier/app/. Read the relevant pages only if any exist. Choose the features this change touches. Write your first answer as one JSON line, starting with {"chosenFeatures": and containing a list of {name,title,reason}. Use the feature name without .md both as name in that list and as scenarioId in the report. If there are no relevant pages, use an empty list and try the app as usual. Repeat that same JSON line immediately before the final report JSON.'
      : '';
  const text = withWorkflowRoleInstructions(task + featureGuidance, params.roleInstructions);
  const reviewGuidance = review && !tryIt
    ? `\n\n${REVIEW_CURRENT_FINDINGS_GUIDANCE}\nRate the quality of the reviewed changes from 1 to 5 in quality.score, with a one-line rationale in quality.rationale.`
    : '';
  const tryItGuidance = targets && tryIt ? `\n\n${viewInstruction}
Make these calls as they stand, in this order, with this Session's own ID as browserSessionId. Opening answers once the page is open. On a new computer that can take a minute, because the browser is installed first. If it reports a failure, open once more, then report could_not_do. Judge the app by what its page shows. Reading the source never replaces a step. If a requested size is unavailable, explain the missing coverage.
${targets.flatMap(target => describeTryItViewCalls({
  viewId: target.viewId, targetId: target.targetId, url: tryIt.app.url, profileId: tryIt.signIn?.profileId,
  emulation: target.emulation,
}, true)).join('\n')}
${tryIt.signIn ? "Follow the Browser's ordinary sign-in and approval controls.\n" : ''}Keep the Browser open until you return the report and keep workspace files read-only.
Every browser.automation call except status and cancelActive also takes ${JSON.stringify(TRY_IT_AUTOMATION_FIELDS)}, with actionKind the last part of its Action ID and a new automationRequestId each time. Pass input as an object, never as a string.
What a step acts on or enters goes inside its payload, never beside it: {"payload":{"locator":"<selector>"}} for tap, with "value" for select and setValue and "text" for type.
A browser.automation.check payload looks like {"locator":"<selector>","expect":{"kind":"text","match":"contains","value":"<text the page shows>"}}. To load the page again use browser.automation.reload with the payload {}.
A freshly opened page has navigationGeneration 0. Afterwards use the number in the latest answer, also for navigationGenerationEnd.
Use browser.automation.check for each expectation. If the check is unavailable, use waitFor or queryElements and describe the outcome. Include the automation request IDs for your steps.
${targets.length > 1 && !review?.tryItRetry ? 'Try every expectation at every named size. Use the same scenarioId, stepId and titles for the same expectation and step at each size.\n' : ''}Name each scenario, each step and its target. Use not_run or could_not_do for steps you could not verify. Do not copy secrets into the report. Link a finding using its tryItStep address.
Do not repeat values you entered in the report’s words. In tryIt.howToTry, briefly describe only what you did in this run to start the app, sign in, or fill it with test data. Include a start command only if you ran it. Refer to passwords and keys by name only. Leave out howToTry if you did none of this.` : '';
  const repairGuidance = repairTargets?.length ? `\n\nMake these calls using this Session's own ID. If the open is accepted or in_progress, repeat the snapshot until the page answers. Use the Browser's ordinary sign-in and approval controls. For each automation call set actionKind to the last part of the Action ID, use a new automationRequestId, and use navigationGeneration 0 on open or the generation from the latest answer. Put the locator, values, and expectations inside payload. Use the check after replaying the test and return its request ID. A check waits for what it expects, so don't check the old locator: the snapshot shows what the page has.
${repairTargets.flatMap(target => describeTryItViewCalls(target, false)).join('\n')}` : '';
  return instruction ? `${text}${reviewGuidance}${tryItGuidance}${repairGuidance}\n\n${instruction}` : text;
}

/** Asks the Agent of a step to name the files it made, so the step returns them from this Session. */
export function buildWorkflowStepReportInstruction(sessionId: string): string {
  return `When you made files for the person, answer only with ${JSON.stringify({
    summary: '...', deliverables: [{ kind: 'workspace_file', sessionId, path: 'relative/path', title: '...' }],
  })}. For a file you already returned with session.update.post, use the artifact reference from its answer. For an outside item in the report, use a deliverable with kind: source_item, its captured title, and address: {kind: "url", url} or {kind: "plugin", open} using the plugin’s openSurface request. Otherwise answer normally.`;
}

/** Session-first leaf adapter. Conversation selection/creation stays in its injected Session owner. */
export function createWorkflowSessionStepExecutor(deps: Readonly<{
  credentials: StoredCredentials;
  /** Frozen role block rendered by ORC's canonical role renderer. */
  resolveRoleInstructions?: (params: Parameters<WorkflowStepExecutor>[0], existing: WorkflowSessionConversation | null) => string | undefined | Promise<string | undefined>;
  workDepth?: number;
  /** Asks the person before a trigger strangers can write to reaches a Session that changes things by itself. */
  action?: WorkflowActionExecutor;
  /** The host publishes correlated structured Review output before storing the step result. */
  materializeReview?: (input: WorkflowSessionReviewInput) => Promise<WorkflowStepExecutionResult>;
  prepareConversation: (params: Parameters<WorkflowStepExecutor>[0]) => Promise<PreparedWorkflowSessionConversation>;
  materializeConversation: (
    prepared: PreparedWorkflowSessionConversation,
    params: Parameters<WorkflowStepExecutor>[0],
  ) => Promise<Readonly<{
    sessionId: string;
    machineAdmissionTransport: NonNullable<Parameters<typeof enqueueWorkflowSessionInput>[0]['machineAdmissionTransport']>;
  }>>;
  homeOrigin?: SendHomeOriginInput;
  readInputContinuation?: ReadWorkflowSessionInputContinuation;
  sessionInput?: Readonly<{
    enqueue: typeof enqueueWorkflowSessionInput;
    observe: typeof observeWorkflowSessionInputResult;
    cancel?: typeof cancelSessionInput;
  }>;
  originSessionInput?: Readonly<{
    withdraw: (input: Readonly<{ sessionId: string; localInputId: string }>) => Promise<'withdrawn' | 'dispatched'>;
    cancelDispatched: (input: Readonly<{ sessionId: string; localInputId: string }>) => Promise<void>;
  }>;
}>): WorkflowStepExecutor {
  const sessionInput = {
    enqueue: enqueueWorkflowSessionInput,
    observe: observeWorkflowSessionInputResult,
    cancel: cancelSessionInput,
    ...deps.sessionInput,
  };
  const execute = async (params: Parameters<WorkflowStepExecutor>[0], allowed?: Readonly<{ input: unknown }>): Promise<WorkflowStepExecutionResult> => {
    const clock = params.invocation.observationDeadline || params.step.timeoutMs !== undefined
      ? createWorkflowObservationClock(params.invocation.observationDeadline) : undefined;
    try {
      return await executeWithDeadline(params, clock, allowed);
    } finally {
      clock?.dispose();
    }
  };
  const executeWithDeadline = async (params: Parameters<WorkflowStepExecutor>[0], clock: WorkflowObservationClock | undefined,
    allowed?: Readonly<{ input: unknown }>): Promise<WorkflowStepExecutionResult> => {
    const held = readHeldSessionStepAsk(params);
    if (held) {
      if (!deps.action) return { kind: 'needs_attention', code: 'approval_unavailable' };
      const unanswered = await settleSessionStepAsk(deps.action, params, deps.workDepth ?? 0, held);
      if (unanswered) return unanswered;
      const { execution: _asked, ...invocation } = params.invocation;
      return await execute({ ...params, invocation }, { input: held.input });
    }
    const onAgentTurnStarted = params.onAgentTurnStarted;
    let inputDeadlineMs = params.invocation.observationDeadline?.kind === 'at'
      ? Date.parse(params.invocation.observationDeadline.expiresAt)
      : undefined;
    const stopTarget = createWorkflowSessionInputStopTargetResolver({ credentials: deps.credentials,
      machineId: params.workspace.machineId });
    const observeSessionInput: typeof observeWorkflowSessionInputResult = input => {
      const onInputMaterialized = input.onInputMaterialized;
      return sessionInput.observe({
        ...input,
        ...(clock && input.onAttentionRequired && input.snapshotAtMs === undefined ? { workingDeadline: clock } : {}),
        ...(onAgentTurnStarted ? { onObservedWorkflowTurn: turnId => onAgentTurnStarted(input.sessionId, turnId) } : {}),
        ...(deps.readInputContinuation ? { onResolvedSessionTarget: stopTarget.remember } : {}),
        ...(onInputMaterialized && clock ? { onInputMaterialized: async (acceptedAtMs: number) => {
          const acceptedDeadlineMs = await onInputMaterialized(acceptedAtMs);
          inputDeadlineMs ??= acceptedDeadlineMs ?? (params.step.timeoutMs === undefined ? undefined : acceptedAtMs + params.step.timeoutMs);
          if (inputDeadlineMs !== undefined) clock.arm(inputDeadlineMs);
          return acceptedDeadlineMs;
        } } : {}),
      });
    };
    const observeAttention = (sessionId: string, localInputId: string) => async (sessionInputAttention: SessionInputAttention) => {
      const observationDeadline = clock?.observeAttention(sessionInputAttention !== null);
      await params.onExecutionObservation?.({ execution: { kind: 'session', sessionId, localInputId }, sessionInputAttention,
        ...(observationDeadline ? { observationDeadline } : {}) });
    };
    const originInput = params.conversationBinding?.kind === 'origin_session'
      || params.execution.conversation?.kind === 'origin_session'
      || (isPreparedWorkflowSessionConversation(params.preparedStep) && params.preparedStep.inputPath === 'origin_session');
    const requestedPermissionCeiling = params.execution.permissionMode;
    let originStopRequested = false;
    const observeOriginInput = async (sessionId: string, localId: string, signal: AbortSignal | undefined) => {
      const withdrawal = new AbortController();
      const observerSignal = signal ? AbortSignal.any([signal, withdrawal.signal]) : withdrawal.signal;
      const observed = await observeSessionInput({
        credentials: deps.credentials, sessionId, localId,
        ...(params.invocation.observationDeadline?.kind === 'at'
          ? { deadlineMs: Date.parse(params.invocation.observationDeadline.expiresAt) }
          : params.step.timeoutMs === undefined ? {} : { timeoutAfterInputMs: params.step.timeoutMs }),
        signal: observerSignal,
        onAttentionRequired: observeAttention(sessionId, localId),
        beforeInputObservation: async () => {
          const control = await params.readOriginInputControl?.() ?? 'running';
          if (control === 'running' || !deps.originSessionInput) return;
          // Missing/runtime-unavailable answers leave the offer intact. The
          // canonical observer keeps waiting on the same exact input.
          try {
            const answer = await deps.originSessionInput.withdraw({ sessionId, localInputId: localId });
            if (answer === 'withdrawn') withdrawal.abort('workflow_origin_input_withdrawn');
            else if (control === 'cancel_requested' && !originStopRequested) {
              await deps.originSessionInput.cancelDispatched({ sessionId, localInputId: localId });
              originStopRequested = true;
            }
          } catch { /* The origin's startup pull will answer when available. */ }
        },
        onInputMaterialized: async (acceptedAtMs) => {
          await params.onInputAccepted({ kind: 'session', sessionId, localInputId: localId }, acceptedAtMs);
        },
      });
      return withdrawal.signal.aborted
        ? { ok: false as const, code: 'cancelled' as const, withdrawn: true }
        : observed;
    };
    const cancelAcceptedInput = async (sessionId: string, localId: string, originOffer = originInput, failureIssue?: SessionRuntimeIssueV1,
      originalInputLocalId?: string) => {
      if (originOffer) {
        if (!deps.originSessionInput) return { kind: 'needs_attention' as const, code: 'workflow_origin_input_withdrawal_unavailable' };
        try {
          const answer = await deps.originSessionInput.withdraw({ sessionId, localInputId: localId });
          if (answer === 'withdrawn') return { kind: 'cancelled' as const, code: 'workflow_origin_input_withdrawn' };
          if (!originStopRequested) {
            await deps.originSessionInput.cancelDispatched({ sessionId, localInputId: localId });
            originStopRequested = true;
          }
          // Stop acceptance is not terminal evidence. Rejoin the same host
          // turn after the authoritative stop request and observe settlement.
          const settled = await observeOriginInput(sessionId, localId, undefined);
          if (!settled.ok) return { kind: 'needs_attention' as const, code: 'workflow_origin_input_stop_pending' };
          const classified = classifyWorkflowSessionInputResult(settled.result);
          if (classified.kind === 'pending') return { kind: 'needs_attention' as const, code: 'workflow_origin_input_stop_pending' };
          return await projectObservedInput(sessionId, localId, classified);
        } catch (error) {
          return { kind: 'needs_attention' as const, code: error instanceof WorkflowSessionCompositionError
            ? error.code : 'workflow_origin_input_withdrawal_unavailable' };
        }
      }
      // The exact Session can outlive this coordinator, but its retained
      // Machine must still match before any Pending or turn mutation.
      let authorizedTarget: NonNullable<Awaited<ReturnType<typeof resolveWorkflowAuthorizedSession>>>['target'] | undefined;
      try {
        const target = await stopTarget.resolve(sessionId, failureIssue);
        if (!target) return { kind: 'needs_attention' as const, code: 'workflow_conversation_unavailable' };
        authorizedTarget = target.resolvedSessionTarget;
      } catch {
        return { kind: 'needs_attention' as const, code: 'workflow_conversation_unavailable' };
      }
      const cancelled = await sessionInput.cancel({ credentials: deps.credentials, sessionId, localId,
        ...(authorizedTarget ? { resolvedSessionTarget: authorizedTarget } : {}),
        ...(failureIssue !== undefined ? { failureIssue } : {}) });
      if (failureIssue !== undefined && cancelled.kind === 'turn_cancel_refused') {
        return { kind: 'needs_attention' as const, code: cancelled.code };
      }
      switch (cancelled.kind) {
        case 'session_stopped':
        case 'wait_cancelled': return { kind: 'cancelled' as const, code: 'session_input_cancelled' };
        case 'pending_retired': return { kind: 'cancelled' as const, code: 'session_input_pending_retired' };
        case 'turn_cancel_requested':
        case 'turn_cancel_refused': {
          // The stop response is not settlement. Observe the same input without
          // the cancelled claim signal, using its existing observation deadline.
          try {
            const settled = await observeSessionInput({
              credentials: deps.credentials, sessionId, localId,
              ...(originalInputLocalId !== undefined ? { originalInputLocalId } : {}),
              ...(authorizedTarget ? { resolvedSessionTarget: authorizedTarget } : {}),
              ...(inputDeadlineMs !== undefined
                ? { deadlineMs: inputDeadlineMs }
                : params.step.timeoutMs === undefined ? {} : { timeoutAfterInputMs: params.step.timeoutMs }),
            });
            return settled.ok ? projectObservedInput(sessionId, localId, classifyWorkflowSessionInputResult(settled.result, settled.replyOutcome))
              : { kind: 'needs_attention' as const, code: settled.code };
          } catch {
            return { kind: 'needs_attention' as const, code: 'session_input_result_read_failed' };
          }
        }
        case 'turn_cancel_unavailable': return { kind: 'needs_attention' as const, code: cancelled.code };
      }
    };
    /** Where Home's queue holds this exact input. `null` once the transcript has it, or when it never arrived. */
    const readQueuedInput = async (sessionId: string, localId: string) => {
      if (isEnrolledRunCredentials(deps.credentials)) await admitEnrolledStepSessionCalls({ credentials: deps.credentials, sessionId });
      return await readPendingQueueV2DeliveryStatusByLocalIdFromServer({ token: deps.credentials.token, sessionId, localId,
        ...(params.signal ? { signal: params.signal } : {}) });
    };
    /** Withdraws an earlier prompt that still waits in its Session. True when the Agent took it and has not finished it. */
    const agentHasEarlierInput = async (earlier: Readonly<{ sessionId: string; localInputId: string }>) => {
      const input = { token: deps.credentials.token, sessionId: earlier.sessionId, localId: earlier.localInputId,
        ...(params.signal ? { signal: params.signal } : {}) };
      const enrolled = isEnrolledRunCredentials(deps.credentials);
      if (enrolled && !await admitEnrolledStepSessionCalls({ credentials: deps.credentials, sessionId: input.sessionId })) return false;
      const outcome = enrolled ? undefined : (await withdrawPendingQueueV2Message({ ...input,
        resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${input.token}` }) })).outcome;
      if (outcome === 'removed') return false;
      const delivery = await readPendingQueueV2DeliveryStatusByLocalIdFromServer(input);
      if (enrolled && delivery?.status === 'queued') {
        await discardPendingQueueV2Messages({ ...input, localIds: [input.localId], reason: 'session_input_cancelled' });
        return false;
      }
      if (delivery && delivery.status !== 'discarded') return true;
      let taken = false;
      const observed = await sessionInput.observe({ credentials: deps.credentials, sessionId: input.sessionId, localId: input.localId,
        snapshotAtMs: Date.now(), onInputMaterialized: async () => { taken = true; },
        ...(params.signal ? { signal: params.signal } : {}) });
      // Home still held it a moment ago, or its turn is still open.
      return taken && (outcome === 'delivery_unknown' || (observed.ok && observed.result.kind === 'pending'));
    };
    // Observation ended because this attempt was aborted. Only an abort with
    // stop authority retires/cancels the exact accepted input; a bare claim
    // interruption leaves the Session turn running for reclaim/reattach.
    const settleAcceptedInputAfterAbort = async (sessionId: string, localId: string, originOffer = originInput,
      originalInputLocalId?: string) => {
      if (classifyWorkflowAbort(params.signal) === 'interrupted') throw new WorkflowRuntimeInterruption();
      return await cancelAcceptedInput(sessionId, localId, originOffer, undefined, originalInputLocalId);
    };
    const settleBeforeAdmissionAfterAbort = (): WorkflowStepExecutionResult => {
      if (classifyWorkflowAbort(params.signal) === 'interrupted') throw new WorkflowRuntimeInterruption();
      return { kind: 'cancelled', code: 'session_input_cancelled' };
    };
    const projectObservedInput = async (
      sessionId: string,
      localInputId: string,
      observed: WorkflowSessionInputObservation,
    ): Promise<WorkflowStepExecutionResult> => {
      const firstText = observed.kind === 'failed' ? observed.firstAssistantText : undefined;
      const rawText = observed.kind === 'completed' ? observed.result
        : observed.kind === 'failed' ? observed.partialText : undefined;
      const textlessFailure = observed.kind === 'failed' && rawText === undefined;
      if (textlessFailure
        ? deps.materializeReview && canRetainTextlessWorkflowReviewEvidence(params.input)
        : rawText !== undefined && needsWorkflowSessionResultMaterialization(params.step.id, params.input)) {
        const interruption = observed.kind === 'failed'
          ? { code: observed.code, ...(observed.runtimeIssueV1 ? { runtimeIssueV1: observed.runtimeIssueV1 } : {}) }
          : undefined;
        const materialized = deps.materializeReview
          ? await deps.materializeReview({ params, sessionId, localInputId, rawText: rawText ?? '',
            ...(firstText !== undefined ? { firstAssistantText: firstText } : {}), ...(interruption ? { interruption } : {}) })
            .catch((error: unknown) => {
              params.signal?.throwIfAborted();
              if (!textlessFailure) throw error;
              logger.warn('[workflow] Review evidence unavailable', { sessionId, error });
              return observed;
            })
          : { kind: 'failed' as const, code: 'review_comment_persistence_unavailable' };
        const result = textlessFailure && materialized.kind === 'failed' ? observed : materialized;
        return projectWorkflowSessionReviewResult(params, { ...result, ...(observed.usage ? { usage: observed.usage } : {}),
          ...(observed.replyOutcome ? { replyOutcome: observed.replyOutcome } : {}) }, firstText ?? rawText);
      }
      switch (observed.kind) {
        case 'completed': return observed;
        case 'needs_attention': return observed;
        case 'failed': return projectWorkflowSessionReviewResult(params, observed, firstText);
        case 'pending': return { kind: 'needs_attention', code: 'workflow_step_timeout' };
        case 'cancelled': return observed.code === WORKFLOW_STEP_STOPPED_BY_PERSON
          ? observed : projectWorkflowSessionReviewResult(params, { ...observed, code: 'session_input_cancelled' });
      }
    };
    const settleObservedInput = (
      sessionId: string,
      localId: string,
      result: Parameters<typeof classifyWorkflowSessionInputResult>[0],
      replyOutcome?: Parameters<typeof classifyWorkflowSessionInputResult>[1],
      observingHome = false,
    ): Promise<WorkflowStepExecutionResult> => {
      const initial = classifyWorkflowSessionInputResult(result, replyOutcome);
      const readContinuation = deps.readInputContinuation;
      if (!readContinuation || observingHome) return projectObservedInput(sessionId, localId, initial);
      return followWorkflowSessionInputContinuation<WorkflowStepExecutionResult>({
        sessionId, localId, initial, signal: params.signal, readDeadlineMs: () => clock?.readExpiresAt(),
        readContinuation: async request => {
          try {
            return await readContinuation(request, stopTarget.readOwner(request.sessionId));
          } catch (error) {
            if (error instanceof Error && error.name === 'AbortError' && !request.signal.aborted) {
              throw new WorkflowRuntimeInterruption();
            }
            throw error;
          }
        },
        onWaiting: sessionQuotaWait => params.onExecutionObservation?.({
          execution: { kind: 'session', sessionId, localInputId: localId }, sessionQuotaWait,
        }) ?? Promise.resolve(),
        observe: nextLocalId => observeSessionInput({
          credentials: deps.credentials, sessionId, localId: nextLocalId, originalInputLocalId: localId,
          ...(inputDeadlineMs !== undefined ? { deadlineMs: inputDeadlineMs }
            : params.step.timeoutMs !== undefined ? { onInputMaterialized: (acceptedAtMs: number) =>
              params.onInputAccepted({ kind: 'session', sessionId, localInputId: localId }, acceptedAtMs) } : {}),
          onAttentionRequired: observeAttention(sessionId, localId),
          signal: params.signal,
        }),
        settle: (settledLocalId, observed) => projectObservedInput(sessionId, settledLocalId, observed),
        ended: (code, message) => ({ kind: 'failed', code, ...(message !== undefined ? { message } : {}) }),
        unavailable: code => ({ kind: 'needs_attention', code }),
        shouldStopOnAbort: () => stopsWorkflowOwnedWork(params.signal),
        stopInput: async (stoppedLocalId, failureIssue) => {
          const stopped = await cancelAcceptedInput(sessionId, stoppedLocalId, false, failureIssue, localId);
          if (stopped.kind === 'needs_attention' && stopped.code !== 'notCurrent') throw new Error(stopped.code);
        },
        abort: async stoppedLocalId => stoppedLocalId === undefined
          ? settleBeforeAdmissionAfterAbort()
          : await settleAcceptedInputAfterAbort(sessionId, stoppedLocalId, originInput && stoppedLocalId === localId, localId),
      });
    };
    const invocationRecordId = params.invocationRecordId ?? params.invocation.logicalInvocationRecordId;
    const stopHomeOriginAfterAbort = async (sessionId: string, localId: string): Promise<WorkflowStepExecutionResult> => {
      if (classifyWorkflowAbort(params.signal) === 'interrupted') throw new WorkflowRuntimeInterruption();
      const pending = { kind: 'needs_attention', code: 'workflow_origin_input_stop_pending' } as const;
      try {
        const stop = await deps.homeOrigin?.(params.runId, { cancel: { invocationRecordId, sessionId } });
        if (stop?.kind !== 'cancel' || stop.sessionId !== sessionId) return pending;
        if (stop.result === 'withdrawn') return { kind: 'cancelled', code: 'workflow_origin_input_withdrawn' };
        const settled = await observeSessionInput({ credentials: deps.credentials, sessionId, localId,
          observeThroughHomeReplyWait: true, snapshotAtMs: Date.now() });
        if (!settled.ok) return pending;
        const classified = classifyWorkflowSessionInputResult(settled.result, settled.replyOutcome);
        return classified.kind === 'pending' ? pending : await projectObservedInput(sessionId, localId, classified);
      } catch {
        return pending;
      }
    };
    const sendHomeOriginInput = async (sessionId: string, text: string): Promise<WorkflowStepExecutionResult | undefined> => {
      const permissionMode = requestedPermissionCeiling ? parsePermissionIntentAlias(requestedPermissionCeiling) : null;
      // The exact offer is recorded before send. Let storage finish its admission before any leaf Stop withdraws it.
      const sent = await deps.homeOrigin?.(params.runId, { input: {
        invocationRecordId, text, ...(permissionMode ? { permissionMode } : {}),
        ...(params.turnPurpose === undefined ? {} : { turnPurpose: params.turnPurpose }),
      } }).catch(error => {
        if (!params.signal?.aborted) throw error;
        return undefined;
      });
      if (sent?.kind === 'refused') return { kind: 'failed', code: sent.code };
      if (sent?.kind !== 'input' || sent.sessionId !== sessionId) return { kind: 'failed', code: 'workflow_execution_target_mismatch' };
      if (sent.result.status === 'rejected') return { kind: 'failed', code: sent.result.code };
      if (sent.result.status === 'outcomeUnknown') return { kind: 'outcome_uncertain', code: sent.result.code };
      return undefined;
    };
    if (params.invocation.execution && !(params.invocation.execution.kind === 'action'
      && (params.invocation.execution.actionId === 'session.spawn_new' || params.invocation.execution.actionId === 'discussion.invite'))) {
      if (params.invocation.execution.kind === 'session_ready') {
        return params.step.inputMode === 'none' ? { kind: 'completed', result: '' }
          : { kind: 'failed', code: 'workflow_execution_target_mismatch' };
      }
      if (params.invocation.execution.kind !== 'session') {
        return { kind: 'failed', code: 'workflow_execution_target_mismatch' };
      }
      const sessionExecution = params.invocation.execution;
      const resumedOrigin = originInput ? await deps.homeOrigin?.(params.runId, {},
        params.signal?.aborted ? undefined : params.signal) : undefined;
      if (resumedOrigin?.kind === 'refused') return { kind: 'failed', code: resumedOrigin.code };
      if (resumedOrigin?.kind === 'home' && resumedOrigin.sessionId !== params.invocation.execution.sessionId) {
        return { kind: 'failed', code: 'workflow_execution_target_mismatch' };
      }
      const observingHomeOrigin = resumedOrigin?.kind === 'home';
      if (observingHomeOrigin && params.signal?.aborted) {
        return await stopHomeOriginAfterAbort(params.invocation.execution.sessionId, params.invocation.execution.localInputId);
      }
      if (observingHomeOrigin && params.offeredOriginText !== undefined) {
        await params.beforeInputAdmission();
        assertWorkflowAdmissionSignal(params.signal);
        const failure = await sendHomeOriginInput(resumedOrigin.sessionId, params.offeredOriginText);
        if (params.signal?.aborted) {
          return await stopHomeOriginAfterAbort(params.invocation.execution.sessionId, params.invocation.execution.localInputId);
        }
        if (failure) return failure;
      }
      const observed = originInput && !observingHomeOrigin
        ? await observeOriginInput(params.invocation.execution.sessionId, params.invocation.execution.localInputId, params.signal)
        : await observeSessionInput({
        credentials: deps.credentials,
        sessionId: params.invocation.execution.sessionId,
        localId: params.invocation.execution.localInputId,
        ...(observingHomeOrigin ? { observeThroughHomeReplyWait: true } : {}),
        onAttentionRequired: observeAttention(params.invocation.execution.sessionId, params.invocation.execution.localInputId),
        ...(params.invocation.observationDeadline?.kind === 'at'
          ? { deadlineMs: Date.parse(params.invocation.observationDeadline.expiresAt) }
          : params.step.timeoutMs === undefined ? {} : { timeoutAfterInputMs: params.step.timeoutMs }),
        onInputMaterialized: acceptedAtMs => params.onInputAccepted(sessionExecution, acceptedAtMs),
        ...(params.signal ? { signal: params.signal } : {}),
      });
      if (!observed.ok && 'withdrawn' in observed && observed.withdrawn) {
        return { kind: 'cancelled', code: 'workflow_origin_input_withdrawn' };
      }
      if (!observed.ok && originInput && observed.code === 'session_not_found') {
        return workflowConversationFailure('session_unavailable', { kind: 'session', ids: [params.invocation.execution.sessionId] },
          { kind: 'unavailable', ids: [observed.code] });
      }
      if (!observed.ok) return observed.code === 'cancelled'
        ? observingHomeOrigin ? await stopHomeOriginAfterAbort(params.invocation.execution.sessionId, params.invocation.execution.localInputId)
          : await settleAcceptedInputAfterAbort(params.invocation.execution.sessionId, params.invocation.execution.localInputId)
        : { kind: 'needs_attention', code: observed.code };
      return settleObservedInput(params.invocation.execution.sessionId, params.invocation.execution.localInputId,
        observed.result, 'replyOutcome' in observed ? observed.replyOutcome : undefined, observingHomeOrigin);
    }
    if (!assertNonEscalatingPermissionMode({
      requestedMode: requestedPermissionCeiling ?? 'default',
      callerMode: params.authorization.admittedPermissionCeiling,
    }).ok) {
      return { kind: 'failed', code: 'workflow_permission_escalation_denied' };
    }
    let prepared: PreparedWorkflowSessionConversation;
    try {
      prepared = isPreparedWorkflowSessionConversation(params.preparedStep)
        ? params.preparedStep
        : await deps.prepareConversation(params);
    } catch (error) {
      if (params.signal?.aborted) return settleBeforeAdmissionAfterAbort();
      if (error instanceof WorkflowSessionCompositionError && (error.code === 'approval_required' || error.code === 'approval_unavailable')) {
        return { kind: 'needs_attention', code: error.code };
      }
      if (error instanceof WorkflowSessionCompositionError && isActionOutcomeUnknownErrorCodeV1(error.code)) {
        return { kind: 'outcome_uncertain', code: error.code };
      }
      if (error instanceof WorkflowSessionCompositionError) return { kind: workflowRuntimeFailureKind(error.runtimeIssueV1), code: error.code,
        ...(error.runtimeIssueV1 ? { runtimeIssueV1: error.runtimeIssueV1 } : {}),
        ...(error.failureCause ? { failureCause: error.failureCause } : {}),
        ...(error.details ? { reasonDetails: error.details } : {}),
        ...(error.message === error.code ? {} : { message: error.message }) };
      throw error;
    }
    const keepsStepSessionDepth = (prepared.existing?.origin?.kind === 'run_step'
      || prepared.existing?.origin?.kind === 'discussion' && params.participant?.kind === 'model'
        && prepared.existing.origin.discussionParticipant?.discussionId === params.origin?.discussion?.discussion.discussionId)
      && params.conversationBinding?.kind !== 'existing_session'
      && params.execution.conversation?.kind !== 'existing_session'
      && prepared.inputPath !== 'origin_session';
    if (keepsStepSessionDepth && prepared.existing?.workDepth === undefined) {
      return workflowConversationFailure('work_depth_unavailable', { kind: 'number' }, { kind: 'unset' });
    }
    const onOriginInputOffered = params.onOriginInputOffered;
    const inputDepth = keepsStepSessionDepth ? prepared.existing?.workDepth
      : deps.workDepth === undefined ? undefined : deps.workDepth + (prepared.existing ? 0 : 1);
    if (prepared.inputPath === 'origin_session' && !prepared.homeOriginSessionId) {
      if (!onOriginInputOffered) {
        return { kind: 'failed', code: 'workflow_origin_input_offer_unavailable' };
      }
      if (!prepared.existing || prepared.existing.sessionId !== params.originSessionId) {
        return workflowConversationFailure(prepared.existing ? 'session_identity_mismatch' : 'origin_session_missing',
          params.originSessionId ? { kind: 'session', ids: [params.originSessionId] } : { kind: 'unset' },
          prepared.existing ? { kind: 'session', ids: [prepared.existing.sessionId] } : { kind: 'unavailable' });
      }
      if (prepared.existing.machineId !== params.workspace.machineId
        || (params.turnPurpose !== 'improve_fix' && !canonicalAbsolutePathsEqual(prepared.existing.directory, params.workspace.directory))) {
        return workflowConversationFailure(prepared.existing.machineId !== params.workspace.machineId ? 'machine_mismatch' : 'workspace_mismatch',
          { kind: 'object' }, { kind: 'object' }, 'conversation_workspace_mismatch');
      }
    }
    // What a Session says about itself comes back through the Home. On a cold computer the sealed step alone decides.
    const runtime = isEnrolledRunCredentials(deps.credentials) ? undefined : prepared.existing?.runtimeSnapshot;
    // The first input uses the selection applied when this Session was started.
    const modelSelection = prepared.freshSession ? undefined : readAuthoredSessionModelSelection(params.execution);
    const trackedTeamModelSelection = runtime?.teamModelSelection;
    const selectedControls = runtime ? resolveSessionRuntimeSnapshot({
      incomingOptions: { directory: params.workspace.directory,
        modelSelection: modelSelection ?? undefined },
      trackedSpawnOptions: { directory: params.workspace.directory,
        ...(trackedTeamModelSelection
          ? { modelSelection: trackedTeamModelSelection }
          : {}),
      },
      ...(trackedTeamModelSelection ? {} : { trackedModelSelection: runtime.modelSelection }),
    }).snapshot : null;
    const review = readWorkflowSessionReviewStep(params.input);
    const assignedViews = resolveWorkflowTryItViews(review, invocationRecordId);
    const repairMarker = (params.conversationBinding ?? params.execution.conversation)?.kind === 'fresh' && requestedPermissionCeiling === 'read-only'
      ? readWorkflowLocatorRepairSessionStep(params.step.id, params.input) : undefined;
    // Any author can write this step and name a saved sign-in in it. Only a search the host started has this Run id.
    const repair = repairMarker && params.runId === workflowLocatorRepairSearchRunIdV1(repairMarker.runId, repairMarker.previousSearchRunId)
      ? repairMarker : undefined;
    const repairTargets = repair?.targets.map((target, ordinal): TryItBrowserTarget => {
      const viewId = workflowLocatorRepairViewIdV1(ordinal);
      return {
        viewId, targetId: target.browserOpen?.targetId ?? viewId,
        url: target.browserOpen?.url ?? '<HTTP(S) URL from the failed test>',
        profileId: target.browserOpen?.profileId,
        emulation: target.browserViewport,
      };
    });
    const text = renderSessionStepPrompt({ input: params.input, result: params.step.result,
      ...(params.step.decisionMode !== undefined ? { decisionMode: params.step.decisionMode } : {}),
      roleInstructions: await deps.resolveRoleInstructions?.(params, prepared.existing) }, review, assignedViews, repairTargets);
    const sidecars = {
      ...(review ? { review: { reviewId: review.prepared.reviewRound.reviewId } } : {}),
      mentions: params.input.references,
      attachments: params.input.attachments,
    };
    // The authored permission is a turn ceiling. Session admission compares it
    // with the live Session policy, while resume keeps the saved preference.
    const requestedMode = requestedPermissionCeiling === undefined ? runtime?.permissionMode?.value : requestedPermissionCeiling;
    // The trigger already constrains this new Session's launch. Carry the same ceiling on its first input.
    const permissionMode = requestedMode && prepared.freshSession && workflowTriggerRequiresAsk(params.origin, params.automationCause)
      ? resolveWorkflowAskSessionPermission(requestedMode)
      : requestedMode;
    if (!params.observationOnly && params.step.inputMode !== 'none' && prepared.existing
      // Without a mode of its own the input runs in the Session's.
      && sessionStepAsksFirst(params, prepared.existing, (prepared.inputPath === 'origin_session' ? null : permissionMode) ?? runtime?.permissionMode?.value)) {
      const shown = describeSessionStepAsk(prepared.existing.sessionId, text,
        prepared.inputPath === 'origin_session' ? undefined : sidecars);
      if (allowed) {
        // The yes is for the message the person saw, and only for that one.
        if (!sameStrictJsonValue(allowed.input, shown)) return { kind: 'failed', code: 'approval_unavailable' };
      } else {
        if (!deps.action) return { kind: 'failed', code: 'approval_context_unavailable' };
        await params.beforeInputAdmission(text);
        assertWorkflowAdmissionSignal(params.signal);
        const unanswered = await askBeforeSessionStepInput(deps.action, params, deps.workDepth ?? 0, shown);
        if (unanswered) return unanswered;
      }
    }
    if (prepared.homeOriginSessionId && deps.homeOrigin) {
      const sessionId = prepared.homeOriginSessionId;
      if (params.step.inputMode === 'none') {
        if (!params.onSessionReady) return { kind: 'failed', code: 'workflow_session_creation_correspondence_unavailable' };
        await params.onSessionReady({ kind: 'session_ready', sessionId });
        return { kind: 'completed', result: '' };
      }
      const localId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: params.runId, invocationRecordId });
      if (!params.observationOnly) {
        // A Home retains its own runtime controls. Ask when the existing external
        // trigger policy requires consent for an origin that can act autonomously.
        if (sessionStepAsksFirst(params, {}, 'bypassPermissions')) {
          const shown = describeSessionStepAsk(sessionId, text);
          if (allowed) {
            if (!sameStrictJsonValue(allowed.input, shown)) return { kind: 'failed', code: 'approval_unavailable' };
          } else {
            if (!deps.action) return { kind: 'failed', code: 'approval_context_unavailable' };
            await params.beforeInputAdmission(text);
            assertWorkflowAdmissionSignal(params.signal);
            const unanswered = await askBeforeSessionStepInput(deps.action, params, deps.workDepth ?? 0, shown);
            if (unanswered) return unanswered;
          }
        }
        await params.beforeInputAdmission(text);
        assertWorkflowAdmissionSignal(params.signal);
        if (!onOriginInputOffered) return { kind: 'failed', code: 'workflow_origin_input_offer_unavailable' };
        await onOriginInputOffered({ kind: 'session', sessionId, localInputId: localId }, text);
        const failure = await sendHomeOriginInput(sessionId, text);
        if (params.signal?.aborted) return await stopHomeOriginAfterAbort(sessionId, localId);
        if (failure) return failure;
      }
      let materialized = false;
      const observe = (snapshot: boolean) => observeSessionInput({
        credentials: deps.credentials, sessionId, localId, observeThroughHomeReplyWait: true,
        onAttentionRequired: observeAttention(sessionId, localId),
        ...(snapshot ? { snapshotAtMs: Date.now() } : params.invocation.observationDeadline?.kind === 'at'
          ? { deadlineMs: Date.parse(params.invocation.observationDeadline.expiresAt) }
          : params.step.timeoutMs === undefined ? {} : { timeoutAfterInputMs: params.step.timeoutMs }),
        onInputMaterialized: async (acceptedAtMs) => {
          materialized = true;
          await params.onInputAccepted({ kind: 'session', sessionId, localInputId: localId }, acceptedAtMs);
        },
        ...(params.signal ? { signal: params.signal } : {}),
      });
      let observed = await observe(params.observationOnly === true);
      if (params.observationOnly && observed.ok && observed.result.kind === 'pending') {
        if (!materialized) return { kind: 'needs_attention', code: 'workflow_admission_ack_uncertain' };
        observed = await observe(false);
      }
      if (!observed.ok) return observed.code === 'cancelled'
        ? await stopHomeOriginAfterAbort(sessionId, localId) : { kind: 'needs_attention', code: observed.code };
      return settleObservedInput(sessionId, localId, observed.result, observed.replyOutcome, true);
    }
    let conversation: Awaited<ReturnType<typeof deps.materializeConversation>>;
    if (params.step.inputMode === 'none') {
      if (!params.onSessionReady) return { kind: 'failed', code: 'workflow_session_creation_correspondence_unavailable' };
      if (!params.observationOnly || prepared.existing) await params.beforeInputAdmission();
      assertWorkflowAdmissionSignal(params.signal);
    }
    try {
      conversation = await deps.materializeConversation(prepared, params);
    } catch (error) {
      if (error instanceof WorkflowSessionCompositionError && error.launchFailure) {
        return { kind: 'failed', code: error.code, message: error.message };
      }
      if (params.signal?.aborted) return settleBeforeAdmissionAfterAbort();
      if (error instanceof WorkflowSessionCompositionError && error.code === 'held_by_person' && prepared.inputPath === 'origin_session') {
        return { kind: 'needs_attention', code: error.code, message: error.message };
      }
      if (error instanceof WorkflowSessionCompositionError && (error.code === 'approval_required' || error.code === 'approval_unavailable')) {
        return { kind: 'needs_attention', code: error.code };
      }
      if (error instanceof WorkflowSessionCompositionError && isActionOutcomeUnknownErrorCodeV1(error.code)) {
        return { kind: 'outcome_uncertain', code: error.code };
      }
      if (error instanceof WorkflowSessionCompositionError) return projectWorkflowSessionReviewResult(params, {
        kind: workflowRuntimeFailureKind(error.runtimeIssueV1), code: error.code,
        ...(error.runtimeIssueV1 ? { runtimeIssueV1: error.runtimeIssueV1 } : {}),
        ...(error.failureCause ? { failureCause: error.failureCause } : {}),
        ...(error.details ? { reasonDetails: error.details } : {}),
        ...(error.message === error.code ? {} : { message: error.message }),
      });
      throw error;
    }
    if (prepared.inputPath === 'origin_session' && prepared.existing && onOriginInputOffered) {
      const localId = deriveWorkflowSessionInputLocalIdV2({
        purpose: 'invocation', runId: params.runId,
        invocationRecordId: params.invocationRecordId ?? params.invocation.logicalInvocationRecordId,
      });
      if (!params.observationOnly) {
        await params.beforeInputAdmission();
        params.signal?.throwIfAborted();
        // This row commit is the producer offer. ORC pulls it into the
        // origin's one input queue; no Session Pending item is written here.
        try {
          await onOriginInputOffered({ kind: 'session', sessionId: prepared.existing.sessionId, localInputId: localId }, text);
        } catch (error) {
          if (params.signal?.aborted && classifyWorkflowAbort(params.signal) !== 'interrupted') {
            await cancelAcceptedInput(prepared.existing.sessionId, localId);
          }
          throw error;
        }
      }
      if (params.signal?.aborted) return await settleAcceptedInputAfterAbort(prepared.existing.sessionId, localId);
      const observed = await observeOriginInput(prepared.existing.sessionId, localId, params.signal);
      if (!observed.ok && 'withdrawn' in observed && observed.withdrawn) {
        return { kind: 'cancelled', code: 'workflow_origin_input_withdrawn' };
      }
      if (!observed.ok && observed.code === 'session_not_found') {
        return workflowConversationFailure('session_unavailable', { kind: 'session', ids: [prepared.existing.sessionId] },
          { kind: 'unavailable', ids: [observed.code] });
      }
      if (!observed.ok) return observed.code === 'cancelled'
        ? await settleAcceptedInputAfterAbort(prepared.existing.sessionId, localId)
        : { kind: 'needs_attention', code: observed.code };
      return settleObservedInput(prepared.existing.sessionId, localId, observed.result, observed.replyOutcome);
    }
    if (params.step.inputMode === 'none') {
      await params.onSessionReady!({ kind: 'session_ready', sessionId: conversation.sessionId });
      return { kind: 'completed', result: '' };
    }
    if (params.observationOnly) {
      const localId = deriveWorkflowSessionInputLocalIdV2({
        purpose: 'invocation', runId: params.runId,
        invocationRecordId: params.invocationRecordId ?? params.invocation.logicalInvocationRecordId,
      });
      let materialized = false;
      const observe = (snapshot: boolean) => observeSessionInput({
        credentials: deps.credentials, sessionId: conversation.sessionId, localId,
        onAttentionRequired: observeAttention(conversation.sessionId, localId),
        ...(snapshot ? { snapshotAtMs: Date.now() } : params.invocation.observationDeadline?.kind === 'at'
          ? { deadlineMs: Date.parse(params.invocation.observationDeadline.expiresAt) }
          : params.step.timeoutMs === undefined ? {} : { timeoutAfterInputMs: params.step.timeoutMs }),
        onInputMaterialized: async (acceptedAtMs) => {
          materialized = true;
          await params.onInputAccepted({ kind: 'session', sessionId: conversation.sessionId, localInputId: localId }, acceptedAtMs);
        },
        ...(params.signal ? { signal: params.signal } : {}),
      });
      // An admitting row can survive interruption before the send. Ask Home for
      // its exact input: one it holds is waited for while the Session comes back,
      // one it never got is sent by a new admission with the same id. Home moves
      // an input from its queue to the transcript, so the queue is read first.
      const queued = params.invocation.execution ? null : await readQueuedInput(conversation.sessionId, localId);
      let observed = await observe(!params.invocation.execution && !queued);
      if (observed.ok && observed.result.kind === 'pending' && !params.invocation.execution) {
        if (!materialized) return { kind: 'needs_attention', code: WORKFLOW_INPUT_NOT_SENT };
        observed = await observe(false);
      }
      if (!observed.ok) return observed.code === 'cancelled'
        ? await settleAcceptedInputAfterAbort(conversation.sessionId, localId)
        : { kind: 'needs_attention', code: observed.code };
      return settleObservedInput(conversation.sessionId, localId, observed.result, observed.replyOutcome);
    }
    await params.beforeInputAdmission(text);
    assertWorkflowAdmissionSignal(params.signal);
    // A resumed step's earlier attempt may still have its prompt in this Session. Left waiting, it holds up the
    // new one; once the Agent took it, sending it again would run the same work twice. A changed instruction is
    // new work and is always sent.
    const earlier = params.recoveryPreviousExecution;
    if (!params.reviewGeneration && !params.recoveryAfterPersonStop && earlier?.kind === 'session' && earlier.sessionId === conversation.sessionId
      && await agentHasEarlierInput(earlier) && params.invocation.recovery?.input.kind !== 'replacement') {
      const resumedAtMs = Date.now();
      await params.onInputAccepted(earlier, resumedAtMs);
      return await execute({ ...params, invocation: { ...params.invocation, execution: earlier,
        ...(params.invocation.observationDeadline || params.step.timeoutMs === undefined ? {}
          : { observationDeadline: { kind: 'at' as const, expiresAt: new Date(resumedAtMs + params.step.timeoutMs).toISOString() } }) } });
    }
    assertWorkflowAdmissionSignal(params.signal);
    const discussionDestination = params.input.discussionReplyTo ?? params.origin?.discussion;
    const attribution = readWorkflowOriginRequester(params.origin, conversation.sessionId);
    const admittedApprovalProfileId = readAdmittedStepApprovalProfileId(params.execution, params.origin,
      prepared.inputPath === 'origin_session' || (prepared.existing !== null
        && (!keepsStepSessionDepth || (prepared.existing.origin?.kind === 'run_step'
          && prepared.existing.origin.runId !== params.runId))));
    const reviewVerification: ReviewVerificationScopeV1 | undefined = review?.tryIt && params.reviewVerification
      ? assignedViews?.length ? {
        reviewId: params.reviewVerification.reviewId, verify: true,
        tryIt: { browserSessionId: conversation.sessionId, viewIds: assignedViews.map(view => view.viewId),
          origin: new URL(review.tryIt.app.url).origin,
          ...(review.tryIt.signIn ? { profileId: review.tryIt.signIn.profileId } : {}) },
      } : undefined
      : repairTargets?.length ? {
        verify: true,
        tryIt: {
          browserSessionId: conversation.sessionId,
          viewIds: repairTargets.map(target => target.viewId),
          profileIdsByView: Object.fromEntries(repairTargets.flatMap(target =>
            target.profileId === undefined ? [] : [[target.viewId, target.profileId]])),
        },
      } : params.reviewVerification;
    // Keep commands intact and add report instructions only to the provider input.
    const reportInstruction = params.step.result?.kind === 'text' && params.step.decisionMode === undefined
      && !review && !reviewVerification
      && parseSpecialCommand(text).type === null && !text.trimStart().startsWith('/')
      ? buildWorkflowStepReportInstruction(conversation.sessionId)
      : undefined;
    const displayText = params.input.displayText ?? (reportInstruction ? text : undefined);
    const admission = await sessionInput.enqueue({
      credentials: deps.credentials,
      ...(reviewVerification ? { reviewVerification } : {}),
      sessionId: conversation.sessionId,
      targetMachineId: params.workspace.machineId,
      // The step's visible number travels on its provenance, so the transcript shows the number the
      // step's heading and Session title show (stamped here, never recomputed by a reader).
      workflow: { purpose: 'invocation', runId: params.runId, invocationRecordId: params.invocationRecordId ?? params.invocation.logicalInvocationRecordId,
        ...(params.stepOrdinal === undefined ? {} : { stepOrdinal: params.stepOrdinal }) },
      ...(inputDepth === undefined ? {} : { workDepth: inputDepth }),
      ...(params.execution.workStartPreferencesV1 ? { workStartPreferencesV1: params.execution.workStartPreferencesV1 } : {}),
      usageLimitRecoveryPreference: readWorkflowStepUsageLimitRecoveryPreference(params.execution),
      text: reportInstruction ? `${text}\n\n${reportInstruction}` : text,
      ...(displayText === undefined ? {} : { displayText }),
      ...sidecars,
      machineAdmissionTransport: conversation.machineAdmissionTransport,
      permissionMode,
      ...(prepared.freshSession ? {} : { incomingResumeOptions: workflowSessionResumeOptions(params.execution, modelSelection) }),
      ...(params.authorization.sourceAuthority
        ? { sourceAuthority: params.authorization.sourceAuthority }
        : {}),
      ...(attribution
        ? { actionRequestAttributionV1: attribution }
        : {}),
      ...(admittedApprovalProfileId !== undefined
        ? { approvalProfileId: admittedApprovalProfileId }
        : {}),
      ...(discussionDestination ? { discussionAddressing: {
        discussionId: discussionDestination.discussion.discussionId,
        messageId: discussionDestination.messageId,
        throughSeq: discussionDestination.throughSeq,
        participantSessionId: conversation.sessionId,
      } } : {}),
      ...(modelSelection === undefined
        ? {}
        : { modelSelectionInput: modelSelection === null ? { modelId: null }
            : selectedControls?.teamModelSelection?.ref
              ?? (selectedControls?.modelSelection
                ? selectedControls.modelSelection.value ?? { modelId: null }
                : undefined)
              ?? modelSelection.ref,
          ...(modelSelection === null ? {} : { modelSelectionUpdatedAt: selectedControls?.modelSelection?.updatedAt ?? modelSelection.updatedAt }) }),
      ...(params.signal ? { signal: params.signal } : {}),
    });
    if (admission.status === 'rejected') return { kind: 'failed',
      // The person who started the Run may no longer use this computer, so the step says that, as a refused new Session does.
      code: admission.failureCause?.phase === 'session.input.committed_machine_binding' && admission.failureCause.errorCode === 'access_removed'
        ? 'machine_access_withdrawn' satisfies SessionLifecycleStateReason : admission.code,
      ...(admission.failureCause ? { failureCause: admission.failureCause } : {}) };
    if (admission.status === 'outcomeUnknown') return { kind: 'outcome_uncertain', code: admission.code };
    try {
      await params.onInputAccepted({
        kind: 'session', sessionId: conversation.sessionId, localInputId: admission.localId,
      });
    } catch (error) {
      if (params.signal?.aborted && classifyWorkflowAbort(params.signal) !== 'interrupted') {
        await cancelAcceptedInput(conversation.sessionId, admission.localId);
      }
      throw error;
    }
    if (params.signal?.aborted) return await settleAcceptedInputAfterAbort(conversation.sessionId, admission.localId);
    if (admission.status === 'held') {
      return { kind: 'needs_attention', code: admission.failureCause?.errorCode ?? admission.code };
    }
    const deadlineMs = params.invocation.observationDeadline?.kind === 'at'
      ? Date.parse(params.invocation.observationDeadline.expiresAt)
      : undefined;
    const observed = await observeSessionInput({
      credentials: deps.credentials,
      sessionId: conversation.sessionId,
      localId: admission.localId,
      onAttentionRequired: observeAttention(conversation.sessionId, admission.localId),
      ...(deadlineMs === undefined ? params.step.timeoutMs === undefined ? {} : { timeoutAfterInputMs: params.step.timeoutMs } : { deadlineMs }),
      onInputMaterialized: acceptedAtMs =>
        params.onInputAccepted({ kind: 'session', sessionId: conversation.sessionId, localInputId: admission.localId }, acceptedAtMs),
      ...(params.signal ? { signal: params.signal } : {}),
    });
    if (!observed.ok) return observed.code === 'cancelled'
      ? await settleAcceptedInputAfterAbort(conversation.sessionId, admission.localId)
      : { kind: 'needs_attention', code: observed.code };
    return settleObservedInput(conversation.sessionId, admission.localId, observed.result, observed.replyOutcome);
  };
  return async params => await execute(params);
}

export type ProductionWorkflowConversationOwner = Readonly<{
  prepare: (params: Omit<Parameters<WorkflowStepPreparer>[0], 'producerBinding'> & Readonly<{
    producerBinding?: WorkflowProducerBinding;
  }>) => Promise<PreparedWorkflowSessionConversation>;
  materialize: (
    prepared: PreparedWorkflowSessionConversation,
    params: Parameters<WorkflowStepExecutor>[0],
  ) => Promise<MaterializedWorkflowSessionConversation>;
}>;

export function isPreparedWorkflowSessionConversation(
  value: unknown,
): value is PreparedWorkflowSessionConversation {
  return typeof value === 'object' && value !== null
    && 'kind' in value && value.kind === 'workflow_session_conversation'
    && 'existing' in value;
}

function workflowSelectionDiagnostic(
  field: keyof WorkflowSessionAuthoringSelection,
  selection: WorkflowSessionAuthoringSelection,
): WorkflowConversationUnavailableDetailsV1['expected'] {
  const value = selection[field];
  if (value === undefined) return { kind: 'unset' };
  if (value === null) return { kind: 'null' };
  if (field === 'agentTarget' && selection.agentTarget?.kind === 'agent') {
    return { kind: 'agent', ids: [`${selection.agentTarget.identity.pluginId}/${selection.agentTarget.identity.localId}`] };
  }
  // Only these schema-owned identifiers are safe to disclose. In particular, configuration
  // option values, terminal names and runtime bags can contain arbitrary private content.
  if ((field === 'profileId' || field === 'acpSessionModeId' || field === 'transcriptStorage'
    || field === 'windowsRemoteSessionLaunchMode' || field === 'windowsRemoteSessionConsole')
    && typeof value === 'string') return { kind: 'string', ...(value ? { ids: [value] } : {}) };
  if (field === 'connectedServices' && selection.connectedServices) {
    return { kind: 'object', ids: Object.entries(selection.connectedServices.bindingsByServiceId).flatMap(([serviceId, binding]) => [
      serviceId, binding.source,
      ...(binding.source === 'connected' ? [binding.selection ?? 'profile',
        ...(binding.profileId ? [binding.profileId] : []), ...('groupId' in binding ? [binding.groupId] : [])] : []),
      ...(binding.source === 'team_resource' ? [binding.resourceId, binding.deliveryMode] : []),
    ]) };
  }
  if (field === 'sessionConfigOptionOverrides' && selection.sessionConfigOptionOverrides) {
    return { kind: 'object', ids: Object.keys(selection.sessionConfigOptionOverrides.overrides) };
  }
  if (Array.isArray(value)) return { kind: 'array' };
  return { kind: typeof value === 'object' ? 'object' : typeof value === 'boolean' ? 'boolean'
    : typeof value === 'number' ? 'number' : 'string' };
}

function assertWorkflowSessionReuseCompatible(
  requested: WorkflowSessionAuthoringSelection,
  actual: WorkflowSessionConversation,
  keepSessionAgent = false,
): void {
  // Explicit existing targets keep their Agent; the canonical resume snapshot
  // decides which authored launch controls can apply when the runner is offline.
  for (const field of WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS) {
    if (keepSessionAgent && field !== 'allowedTools' && field !== 'unlistedTools' && field !== 'approvalProfileId') continue;
    // Session Pending applies message fields. Other application capabilities do not
    // change Workflow reuse policy: no settings Actions run on retained Sessions.
    if (EXISTING_SESSION_FIELD_APPLICATIONS[field].via === 'message' || requested[field] === undefined) continue;
    const retained = field === 'agentTarget' ? actual.agentTarget : actual.runtimeSelection?.[field];
    let retainedSelection = field === 'agentTarget' ? { agentTarget: actual.agentTarget } : actual.runtimeSelection ?? {};
    if (field === 'capabilitySelection' && requested.capabilitySelection && actual.runtimeSelection?.capabilitySelection
      && areSessionCapabilitySelectionsEquivalentV1(requested.capabilitySelection, actual.runtimeSelection.capabilitySelection)) continue;
    let requestedValue: unknown = requested[field];
    let retainedValue: unknown = retained;
    // A Session records only what was chosen, so an unset field matches an authored "nothing chosen".
    if (requestedValue === null) retainedValue = retained ?? null;
    // Every Agent reports the runtime it started with; without a chosen one there is nothing to compare.
    if (field === 'runtimeDescriptorV1' && requestedValue === null) continue;
    if (field === 'connectedServices') {
      if (requested.connectedServices) requestedValue = projectConnectedServiceBindingsForChild(requested.connectedServices);
      if (actual.runtimeSelection?.connectedServices) {
        retainedValue = projectConnectedServiceBindingsForChild(actual.runtimeSelection.connectedServices);
      }
    }
    if (field === 'unlistedTools') retainedValue = retained ?? 'ask';
    if (field === 'acpSessionModeId') {
      requestedValue = resolveSessionModeOverrideValue(requested.acpSessionModeId, actual.sessionModes);
      // A chosen mode must be the one the Agent runs in. Without one, compare with what was chosen
      // for the Session: an Agent also reports a mode of its own that nobody chose.
      const retainedModeId = resolveSessionModeOverrideValue(requestedValue !== '' && actual.sessionModes
        ? actual.sessionModes.currentModeId : actual.runtimeSelection?.acpSessionModeId, actual.sessionModes);
      retainedValue = retainedModeId;
      retainedSelection = retainedModeId ? { acpSessionModeId: retainedModeId } : {};
    }
    if (field === 'sessionConfigOptionOverrides') {
      const requestedConfig = requested.sessionConfigOptionOverrides;
      const retainedConfig = actual.runtimeSelection?.sessionConfigOptionOverrides;
      if (requestedConfig && Object.keys(requestedConfig.overrides).some((id) => !retainedConfig?.overrides[id])) {
        throw workflowConversationUnavailable(field, workflowSelectionDiagnostic(field, requested), workflowSelectionDiagnostic(field, retainedSelection));
      }
      requestedValue = requestedConfig && Object.fromEntries(Object.entries(requestedConfig.overrides).map(([id, entry]) => [id, entry.value]));
      retainedValue = requestedConfig && retainedConfig && Object.fromEntries(Object.keys(requestedConfig.overrides)
        .map((id) => [id, retainedConfig.overrides[id]?.value]));
    }
    if (retainedValue === undefined
      || createCanonicalJsonSigningInput(requestedValue) !== createCanonicalJsonSigningInput(retainedValue)) {
      throw workflowConversationUnavailable(field, workflowSelectionDiagnostic(field, requested), workflowSelectionDiagnostic(field, retainedSelection));
    }
  }
}

/** Session identity stays exact; authored continuity is interpreted by the common binder. */
export function createProductionWorkflowConversationOwner(deps: Readonly<{
  credentials?: StoredCredentials;
  serverId?: string;
  machineId: string;
  homeOrigin?: SendHomeOriginInput;
  createFreshConversation: CreateFreshWorkflowSessionConversation;
  resolveFrozenRole?: (params: Pick<Parameters<WorkflowStepExecutor>[0], 'step' | 'invocation' | 'role'>) => ResolvedRoleV1 | undefined;
  resolveSharedRunConversation: (params: Readonly<{
    runId: string;
    invocation: WorkflowProgressEnvelopeV1;
    conversationBinding?: WorkflowConversationBinding;
  }>) => Promise<WorkflowSessionConversation | null>;
  resolveProducerConversation: (params: Readonly<{
    runId: string;
    producer: WorkflowAuthoredProducerRef;
    invocation: WorkflowProgressEnvelopeV1;
    producerBinding?: WorkflowProducerBinding;
  }>) => Promise<WorkflowSessionConversation | null>;
  resolveExistingSessionConversation: (params: Readonly<{
    sessionId: string;
    machineId: string;
    signal?: AbortSignal;
    onUnavailable?: (details: WorkflowConversationUnavailableDetailsV1) => void;
  }>) => Promise<WorkflowSessionConversation | null>;
}>): ProductionWorkflowConversationOwner {
  const readExisting = async (params: Parameters<typeof deps.resolveExistingSessionConversation>[0]) => {
    let refusal: WorkflowConversationUnavailableDetailsV1 | undefined;
    const actual = await deps.resolveExistingSessionConversation({ ...params, onUnavailable: (details) => { refusal = details; } });
    if (!actual && refusal) throw new WorkflowSessionCompositionError(refusal.code, refusal.code, refusal);
    return actual;
  };
  return {
    prepare: async (params): Promise<PreparedWorkflowSessionConversation> => {
      params.signal?.throwIfAborted();
      if (params.participant?.kind === 'session') {
        if (deps.serverId && params.participant.session.serverId !== deps.serverId
          && !await isServerProfileHomeIdentity(deps.serverId, params.participant.session.serverId)) {
          throw new WorkflowSessionCompositionError('target_unavailable');
        }
        if (params.conversationBinding?.kind !== 'existing_session'
          || params.conversationBinding.sessionId !== params.participant.session.sessionId
          || params.conversationBinding.machineId !== params.participant.machineId) {
          throw new WorkflowSessionCompositionError('workflow_execution_target_mismatch');
        }
      }
      if (params.invocation.execution?.kind === 'action'
        && (params.invocation.execution.actionId === 'session.spawn_new'
          || (params.invocation.execution.actionId === 'discussion.invite' && params.participant?.kind === 'model'))) {
        return { kind: 'workflow_session_conversation', existing: null, freshSession: true };
      }
      const isOrigin = params.conversationBinding?.kind === 'origin_session'
        || params.execution.conversation?.kind === 'origin_session';
      if (!params.invocation.execution && isOrigin && params.invocation.recovery?.conversation === 'fresh_agent') {
        throw new WorkflowSessionCompositionError('workflow_recovery_conversation_unsupported');
      }
      const resolution = resolveWorkflowConversationSelection(params);
      if (resolution.kind === 'unavailable') throw workflowConversationUnavailable('recovery_execution_missing');
      if (resolution.kind === 'observe') {
        if (resolution.execution.kind !== 'session' && resolution.execution.kind !== 'session_ready') {
          throw new WorkflowSessionCompositionError('workflow_execution_target_mismatch');
        }
        // The executor rejoins this input directly. Neither fresh selection nor
        // a configuration/workspace read may replace or prevent its observation.
        return { kind: 'workflow_session_conversation', existing: null,
          ...(isOrigin ? { inputPath: 'origin_session' as const } : {}) };
      }
      if (isOrigin && !params.onOriginInputOffered) {
        throw new WorkflowSessionCompositionError('workflow_origin_input_offer_unavailable');
      }
      const selection = resolution.kind === 'select' ? resolution.binding : null;
      if ((selection?.kind === 'existing_session' || isOrigin) && params.execution.workspace?.kind === 'new_worktree') {
        throw workflowConversationUnavailable('workspace_mismatch', { kind: 'object', ids: ['new_worktree'] },
          { kind: 'object', ids: [selection?.kind ?? 'origin_session'] }, 'conversation_workspace_mismatch');
      }
      let existing: WorkflowSessionConversation | null = null;
      if (resolution.kind === 'retained') {
        if (resolution.execution.kind !== 'session' && resolution.execution.kind !== 'session_ready') {
          throw workflowConversationUnavailable('target_kind_mismatch', { kind: 'session' }, { kind: resolution.execution.kind });
        }
        const machineId = params.recoveryPreviousWorkspace?.machineId;
        if (!machineId) throw workflowConversationUnavailable('machine_mismatch', { kind: 'string' }, { kind: 'unset' });
        existing = await readExisting({
          sessionId: resolution.execution.sessionId, machineId,
          ...(params.signal ? { signal: params.signal } : {}),
        });
        if (!existing) throw workflowConversationUnavailable('session_unavailable', { kind: 'session', ids: [resolution.execution.sessionId] });
      } else if (selection?.kind === 'shared') {
        existing = await deps.resolveSharedRunConversation({ runId: params.runId, invocation: params.invocation,
          conversationBinding: selection });
      } else if (selection?.kind === 'from_step') {
        existing = await deps.resolveProducerConversation({
          runId: params.runId,
          producer: selection.producer,
          invocation: params.invocation,
          ...(params.producerBinding ? { producerBinding: params.producerBinding } : {}),
        });
        if (!existing) throw workflowConversationUnavailable('producer_conversation_missing', { kind: 'session', ids: [selection.producer.blockId] });
      } else if (selection?.kind === 'existing_session') {
        existing = await readExisting({
          sessionId: selection.sessionId,
          machineId: selection.machineId,
          ...(params.signal ? { signal: params.signal } : {}),
        });
        if (!existing) throw workflowConversationUnavailable('session_unavailable', { kind: 'session', ids: [selection.sessionId] });
      } else if (selection?.kind === 'origin_session') {
        if (!params.originSessionId) throw workflowConversationUnavailable('origin_session_missing');
        const origin = await deps.homeOrigin?.(params.runId, {}, params.signal);
        if (origin?.kind === 'refused') throw new WorkflowSessionCompositionError(origin.code);
        if (origin?.kind === 'home') {
          if (origin.sessionId !== params.originSessionId) throw new WorkflowSessionCompositionError('workflow_execution_target_mismatch');
          return { kind: 'workflow_session_conversation', existing: null, inputPath: 'origin_session', homeOriginSessionId: origin.sessionId };
        }
        existing = await readExisting({
          sessionId: params.originSessionId, machineId: deps.machineId,
          ...(params.signal ? { signal: params.signal } : {}),
        });
        if (!existing || existing.sessionId !== params.originSessionId) {
          throw workflowConversationUnavailable(existing ? 'session_identity_mismatch' : 'session_unavailable',
            { kind: 'session', ids: [params.originSessionId] }, existing ? { kind: 'session', ids: [existing.sessionId] } : { kind: 'unavailable' });
        }
      }
      if (isOrigin && existing && existing.machineId !== deps.machineId) {
        throw workflowConversationUnavailable('machine_mismatch', { kind: 'string', ids: [deps.machineId] }, { kind: 'string', ids: [existing.machineId] });
      }
      if (isOrigin && (!existing || !params.originSessionId || existing.sessionId !== params.originSessionId)) {
        throw workflowConversationUnavailable(existing && params.originSessionId ? 'session_identity_mismatch' : 'origin_session_missing',
          params.originSessionId ? { kind: 'session', ids: [params.originSessionId] } : { kind: 'available' },
          existing ? { kind: 'session', ids: [existing.sessionId] } : { kind: 'unavailable' });
      }
      if (existing && selection?.kind !== 'existing_session' && !isOrigin && resolution.kind !== 'retained') {
        const actual = await readExisting({
          sessionId: existing.sessionId, machineId: existing.machineId,
          ...(params.signal ? { signal: params.signal } : {}),
        });
        if (!actual) throw workflowConversationUnavailable('session_unavailable', { kind: 'session', ids: [existing.sessionId] });
        existing = actual;
      }
      const admittedApprovalProfileId = readAdmittedStepApprovalProfileId(params.execution, params.origin,
        isOrigin || (existing !== null && (selection?.kind === 'existing_session'
          || (existing.origin?.kind !== 'run_step' || existing.origin.runId !== params.runId)
          && !(existing.origin?.kind === 'discussion' && params.participant?.kind === 'model'
            && existing.origin.discussionParticipant?.discussionId === params.origin?.discussion?.discussion.discussionId))));
      const baseSelection = admittedApprovalProfileId !== undefined && params.execution.approvalProfileId === undefined
        ? { ...params.execution, approvalProfileId: admittedApprovalProfileId }
        : params.execution;
      const effectiveSelection = ('tools' in params && params.tools !== undefined) || params.step.decisionMode !== undefined
        ? { ...baseSelection, allowedTools: [] as string[], unlistedTools: 'deny' as const }
        : baseSelection;
      if (existing && selection?.kind !== 'existing_session' && !isOrigin) {
        assertWorkflowSessionReuseCompatible(effectiveSelection, existing);
      } else if (existing && (selection?.kind === 'existing_session' || isOrigin)) {
        assertWorkflowSessionReuseCompatible(effectiveSelection, existing, true);
      }
      params.signal?.throwIfAborted();
      return {
        kind: 'workflow_session_conversation',
        existing,
        ...(isOrigin ? { inputPath: 'origin_session' as const } : existing ? {} : { freshSession: true as const }),
      };
    },
    materialize: async (prepared, params) => {
      const { conversation: authoredConversation, workspace: _workspace, ...authoredSelection } = params.execution;
      const directory = authoredConversation?.kind === 'fresh' ? authoredConversation.directory : undefined;
      if (prepared.existing) {
        if (prepared.existing.machineId !== params.workspace.machineId) {
          throw workflowConversationUnavailable('machine_mismatch', { kind: 'string', ids: [prepared.existing.machineId] },
            { kind: 'string', ids: [params.workspace.machineId] }, 'conversation_workspace_mismatch');
        }
        if (!directory && !(prepared.inputPath === 'origin_session' && params.turnPurpose === 'improve_fix')
          && !canonicalAbsolutePathsEqual(prepared.existing.directory, params.workspace.directory)) {
          throw workflowConversationUnavailable('workspace_mismatch', { kind: 'object' }, { kind: 'object' }, 'conversation_workspace_mismatch');
        }
        if (params.step.inputMode === 'none' || (!params.observationOnly && (
          params.conversationBinding?.kind === 'existing_session' || params.execution.conversation?.kind === 'existing_session'
          || prepared.inputPath === 'origin_session'
        ))) {
          const credentials = deps.credentials;
          if (!credentials) throw workflowConversationUnavailable('account_scope_unavailable');
          params.signal?.throwIfAborted();
          const requestedSessionId = prepared.inputPath === 'origin_session'
            ? params.originSessionId
            : params.conversationBinding?.kind === 'existing_session'
              ? params.conversationBinding.sessionId
              : params.execution.conversation?.kind === 'existing_session'
                ? params.execution.conversation.sessionId
                : prepared.existing.sessionId;
          const requestedMachineId = prepared.inputPath === 'origin_session'
            ? deps.machineId
            : params.conversationBinding?.kind === 'existing_session'
              ? params.conversationBinding.machineId
              : params.execution.conversation?.kind === 'existing_session'
                ? (params.execution.conversation.machineId ?? params.workspace.machineId)
                : params.workspace.machineId;
          if (!requestedSessionId) throw workflowConversationUnavailable('origin_session_missing');
          let refusal: WorkflowConversationUnavailableDetailsV1 | undefined;
          const authorized = consumeVerifiedWorkflowSessionAuthorization(prepared.existing, {
            credentials,
            sessionId: requestedSessionId,
            machineId: requestedMachineId,
          }) ?? await resolveWorkflowAuthorizedSession({ credentials,
            sessionId: requestedSessionId, machineId: requestedMachineId,
            onUnavailable: (details) => { refusal = details; },
            ...(params.signal ? { signal: params.signal } : {}) });
          if (!authorized) throw refusal ? new WorkflowSessionCompositionError(refusal.code, refusal.code, refusal)
            : workflowConversationUnavailable('session_unavailable', { kind: 'session', ids: [requestedSessionId] });
          // A live origin receives context through its existing host input queue.
          // It needs neither native resume support nor another launch/configuration request.
          if (prepared.inputPath === 'origin_session' && authorized.target.rawSession.active === true) {
            return prepared.existing;
          }
          // Nobody's sign-in starts this Session here: the Home asks this computer to once the message waits in it.
          if (params.step.inputMode !== 'none' && isSessionNamedByHeldWorkflowStart(credentials, requestedSessionId)) return prepared.existing;
          // Somebody else's computer that starts this Session without the person's sign-in does so for the message itself, asked by the Home.
          if (params.step.inputMode !== 'none' && prepared.existing.machineId !== deps.machineId
            && await isAnotherPersonsMachine({ credentials, machineId: prepared.existing.machineId, sessionStart: 'scoped',
              ...(params.signal ? { signal: params.signal } : {}) })) return prepared.existing;
          const resumed = await requestInactiveSessionResume({ credentials,
            sessionId: prepared.existing.sessionId, requestId: `workflow:${params.runId}:${params.invocationRecordId ?? params.invocation.logicalInvocationRecordId}:session-ready`,
            rawSession: authorized.target.rawSession, sessionEncryptionMode: authorized.target.mode, metadata: authorized.metadata,
            executionAuthority: 'account_automation',
            incomingOptions: workflowSessionResumeOptions(params.execution), waitForReady: true,
            machineRpcTransport: async (method, request, options) => await callExactMachineRpc({
              credentials, machineId: prepared.existing!.machineId, requireCurrentMachine: true, requireOnlineIfKnown: true,
              authorityCeiling: 'account_automation', method, request, ...options,
            }),
            ...(params.signal ? { signal: params.signal } : {}) });
          if (!resumed.ok) {
            // An authored Pending input can be accepted even while the readiness check reports a Stop hold.
            if (resumed.code === 'held_by_person' && params.step.inputMode !== 'none' && prepared.inputPath !== 'origin_session') {
              return prepared.existing;
            }
            if (resumed.code === 'held_by_person') throw new WorkflowSessionCompositionError(resumed.code, resumed.message);
            const reason = resumed.spawnRefusalReason;
            const launchDetail = resumed.errorDetail?.kind === 'launch_error' ? resumed.errorDetail : undefined;
            const custodyRefusal = readRequesterSessionCustodyRefusalCode(reason);
            const code = custodyRefusal && launchDetail?.failureCause?.code === custodyRefusal ? launchDetail.code : reason;
            const cause = launchDetail?.failureCause?.code === reason ? launchDetail?.failureCause : undefined;
            const runtimeIssue = reason && code ? projectSessionRuntimeIssueMetadataV1({
              v: 1, scope: 'primary_session', status: 'failed', code, source: 'unknown', occurredAt: Date.now(),
              failureCause: { phase: cause?.phase ?? 'client_start', failureReason: cause?.failureReason ?? 'unknown', code: reason },
            }) : undefined;
            // Persist only the known removal token from the Machine refusal, never the raw RPC message.
            const targetRefusal = resumed.code === 'machine_target_not_current'
              && resumed.details && typeof resumed.details === 'object' && 'reason' in resumed.details
              ? resumed.details.reason : undefined;
            const message = targetRefusal === 'machine_revoked_or_replaced' ? targetRefusal
              : resumed.messageFromLaunch ? resumed.code : resumed.message;
            throw new WorkflowSessionCompositionError(resumed.code, message,
              undefined, undefined, runtimeIssue, resumed.failureCause);
          }
        }
        return prepared.existing;
      }
      params.signal?.throwIfAborted();
      if (!params.execution.agentTarget) throw new WorkflowSessionCompositionError('target_unavailable');
      const toolFree = params.tools !== undefined || params.step.decisionMode !== undefined;
      const selection = toolFree
        ? { ...authoredSelection, allowedTools: [...(params.tools ?? [])], unlistedTools: 'deny' as const }
        : authoredSelection;
      const frozenRole = deps.resolveFrozenRole?.(params);
      const initialTitle = params.stepOrdinal === undefined ? null : formatWorkflowStepSessionTitle({
        step: params.step, stepOrdinal: params.stepOrdinal,
        ...(params.item ? { item: params.item } : {}),
      });
      const conversation = await deps.createFreshConversation({
        selection,
        ...(directory ? { directory } : {}),
        ...(toolFree ? { tools: params.tools ?? ([] as const) } : {}),
        ...(params.participant?.kind === 'model' ? { launch: params.participant.launch } : {}),
        ...(frozenRole ? { frozenRole } : {}),
        ...(params.admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1: params.admittedPresetSecretBindingsV1 } : {}),
        ...(params.initialTriggers?.length ? { initialTriggers: params.initialTriggers } : {}),
        ...(initialTitle === null ? {} : { initialTitle }),
        workspace: params.workspace,
        ...(params.sessionStartBaseProvenance ? { sessionStartBaseProvenance: params.sessionStartBaseProvenance } : {}),
        ...(params.invocation.workspace?.poolWorkerStart ? { poolWorkerStart: params.invocation.workspace.poolWorkerStart } : {}),
        pendingPoolCapacityWait: params.invocation.poolCapacityWait,
        onPoolCapacityWait: params.onPoolCapacityWait,
        invocationRecordId: params.invocationRecordId ?? params.invocation.logicalInvocationRecordId,
        creationKey: readWorkflowStepSessionCreationKey(params.runId, params.invocationRecordId ?? params.invocation.logicalInvocationRecordId),
        startupAuthorization: params.authorization,
        ...(params.invocation.reason?.code === WORKFLOW_STEP_STOPPED_WITH_DAEMON
          && params.invocation.execution?.kind !== 'session' ? { restartBeforeSpawn: true } : {}),
        ...(params.source ? { source: params.source } : {}),
        ...(params.sourceKey ? { sourceKey: params.sourceKey } : {}),
        ...(params.frozenChildrenSavedBy ? { frozenChildrenSavedBy: params.frozenChildrenSavedBy } : {}),
        ...(params.automationCause ? { automationCause: params.automationCause } : {}),
        ...(params.workflowApprovalProfileSource ? { workflowApprovalProfileSource: params.workflowApprovalProfileSource } : {}),
        startedBy: params.startedBy,
        startReviewedProfile: params.startReviewedProfile,
        ...(params.origin ? { origin: params.origin } : {}),
        ...(params.invocation.execution?.kind === 'action' && params.invocation.execution.actionId === 'discussion.invite'
          ? { retainedInvitationApproval: params.invocation.execution } : {}),
        onInvitationApproval: async execution => await params.onExecutionObservation?.({ execution }),
        ...(params.invocation.execution?.kind === 'action' && params.invocation.execution.actionId === 'session.spawn_new'
          && params.invocation.execution.awaitedOperations?.[0]
          ? { retainedStartupOperation: params.invocation.execution.awaitedOperations[0],
            retainedStartupOperationSnapshot: params.invocation.execution.output
              && typeof params.invocation.execution.output === 'object' && !Array.isArray(params.invocation.execution.output)
              && 'operation' in params.invocation.execution.output
              ? params.invocation.execution.output.operation : undefined } : {}),
        onStartupObservation: async (operation, serverId) => {
          if (operation.actionId !== 'session.spawn_new' || operation.scope.machineId !== params.workspace.machineId) {
            throw new Error('workflow_invocation_fact_conflict');
          }
          const creationKey = readWorkflowStepSessionCreationKey(params.runId, params.invocationRecordId ?? params.invocation.logicalInvocationRecordId);
          await params.onExecutionObservation?.({ execution: { kind: 'action', actionId: operation.actionId,
            actionRequestId: creationKey, localInputId: creationKey, input: { creationKey },
            output: projectNativeJsonValueForTransport({ operation }),
            awaitedOperations: [{ key: 'startup', serverId,
              machineId: params.workspace.machineId, operationId: operation.operationId }] },
            ...(operation.setupReview ? { setupConsentOutput: { operation } } : {}) });
        },
        ...(params.observationOnly ? { observationOnly: true } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
      });
      params.signal?.throwIfAborted();
      if (conversation.machineId !== params.workspace.machineId
        || ((!directory || params.workspace.machineId !== deps.machineId) && (!conversation.directory || !canonicalAbsolutePathsEqual(conversation.directory, params.workspace.directory)))) {
        throw conversation.machineId !== params.workspace.machineId
          ? workflowConversationUnavailable('machine_mismatch', { kind: 'string', ids: [params.workspace.machineId] }, { kind: 'string', ids: [conversation.machineId] })
          : workflowConversationUnavailable('workspace_mismatch', { kind: 'object' }, { kind: 'object' });
      }
      return conversation;
    },
  };
}

/**
 * Concrete daemon Session composition. Durable invocation rows remain the
 * only conversation correspondence store: these read callbacks project prior
 * exact Session ids and this adapter creates only genuinely fresh Sessions.
 */
export function createProductionWorkflowSessionStepExecutor(deps: Readonly<{
  credentials: StoredCredentials;
  workDepth?: number;
  resolveRoleInstructions?: (params: Parameters<WorkflowStepExecutor>[0], existing: WorkflowSessionConversation | null) => string | undefined | Promise<string | undefined>;
  resolveFrozenRole?: Parameters<typeof createProductionWorkflowConversationOwner>[0]['resolveFrozenRole'];
  machineId: string;
  machineAdmissionTransport: NonNullable<Parameters<typeof enqueueWorkflowSessionInput>[0]['machineAdmissionTransport']>;
  /** Canonical prepared Session-creation owner; this adapter never authors raw spawn options. */
  createFreshConversation: CreateFreshWorkflowSessionConversation;
  resolveSharedRunConversation: (params: Readonly<{
    runId: string;
    invocation: WorkflowProgressEnvelopeV1;
    conversationBinding?: WorkflowConversationBinding;
  }>) => Promise<WorkflowSessionConversation | null>;
  resolveProducerConversation: (params: Readonly<{
    runId: string;
    producer: WorkflowAuthoredProducerRef;
    invocation: WorkflowProgressEnvelopeV1;
    producerBinding?: WorkflowProducerBinding;
  }>) => Promise<WorkflowSessionConversation | null>;
  resolveExistingSessionConversation: Parameters<typeof createProductionWorkflowConversationOwner>[0]['resolveExistingSessionConversation'];
  sessionInput?: Parameters<typeof createWorkflowSessionStepExecutor>[0]['sessionInput'];
  originSessionInput?: Parameters<typeof createWorkflowSessionStepExecutor>[0]['originSessionInput'];
  materializeReview?: Parameters<typeof createWorkflowSessionStepExecutor>[0]['materializeReview'];
}>): WorkflowStepExecutor {
  const conversations = createProductionWorkflowConversationOwner(deps);
  return createWorkflowSessionStepExecutor({
    credentials: deps.credentials,
    ...(deps.workDepth !== undefined ? { workDepth: deps.workDepth } : {}),
    ...(deps.resolveRoleInstructions ? { resolveRoleInstructions: deps.resolveRoleInstructions } : {}),
    ...(deps.sessionInput ? { sessionInput: deps.sessionInput } : {}),
    ...(deps.originSessionInput ? { originSessionInput: deps.originSessionInput } : {}),
    ...(deps.materializeReview ? { materializeReview: deps.materializeReview } : {}),
    prepareConversation: async (params) => await conversations.prepare(params),
    materializeConversation: async (prepared, params) => {
      const conversation = await conversations.materialize(prepared, params);
      return { sessionId: conversation.sessionId, machineAdmissionTransport: deps.machineAdmissionTransport };
    },
  });
}
