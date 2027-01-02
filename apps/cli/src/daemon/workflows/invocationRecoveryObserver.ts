import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { readSessionAwarenessProcessTerminalStateV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import type { StoredCredentials } from '@/persistence';
import { hasPhysicalSessionDeletion } from '@/api/changes';
import { resolveSessionRuntimeSnapshot } from '@/daemon/sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot';
import { resolveSessionConfigOptionOverridesFromMetadataSnapshot } from '@/agent/runtime/sessionConfigOptionOverrideSync';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS, WorkflowSessionAuthoringSelectionSchema } from '@happier-dev/protocol/workflows/workflowV1';
import { SessionOwnerCompatibilityViewV1Schema, readSessionModesMetadata } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readAppliedSessionCapabilitySelectionFromMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { readSessionProjectKeyProjection } from '@/session/metadata/readSessionProjectKeyProjection';
import type { WorkflowSessionConversation } from './sessionStepExecutor';
import { isAxiosError } from 'axios';
import { discardPendingQueueV2Messages } from '@/api/session/pendingQueueV2Transport';
import { POOL_WITHOUT_ACCOUNT } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { WORKFLOW_STEP_STOPPED_BY_PERSON, readDeferredWorkflowSessionStartupApprovalV1, readWorkflowInvocationActionApprovalV1, type WorkflowConversationUnavailableDetailsV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunStartResponseAnswerSchema, readExecutionRunStartRunCreation } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import type { SessionAgentTransitionSelectionV1 } from '@happier-dev/protocol/sessions/agentTransition';
import { SESSION_AGENT_TRANSITION_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/sessionAgentTransitionActionFamily';
import { SESSION_CONTINUATION_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import type { WorkflowAccountRunActionDeps, WorkflowProgressEnvelopeV1, WorkflowMaterializedLeafV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol';
import { ActionIdSchema, isIntentRunStartActionIdV1, REVIEW_SETTLE_ROUND_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { ActionOperationCompletionOutputV1Schema, prepareActionCompletionV1, resumeActionCompletionV1, readActionCompletionRunObservationV1, isActionCompletionRunObservationPendingV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { ProjectCommandActionOutputV1Schema } from '@happier-dev/protocol/actions/actionCompletion';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readProjectSetupConsentHoldV1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { DaemonAgentInstallStartResponseSchema, MachinesAgentsInstallInputSchema } from '@happier-dev/protocol/daemon/agentInstallJobs';
import { isMachineSetupOperationActionIdV1, SESSION_AGENT_READINESS_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionOperationGetV1ResponseSchema, ActionOperationSnapshotV1Schema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionSpawnNewActionIdV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionCompletionOperation, ActionCompletionRun } from '@happier-dev/protocol/actions/actionCompletion';
import { readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { buildInactiveSessionResumeSnapshot } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { cancelSessionInput } from '@/session/services/cancelSessionInput';
import { retireWorkflowSessionInput } from './retireWorkflowSessionInput';
import { requestSessionStop } from '@/session/services/requestSessionStop';
import { stopDaemonSession } from '@/daemon/controlClient';
import { isTerminalHostPhysicallyRetiredStopResult } from '@/daemon/sessions/stopSessionContract';
import type { ResolvedSessionTransportTarget } from '@/session/services/resolveSessionTransportContext';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { deriveHeldWorkflowStepSessionId, isHeldWorkflowStepSession, readWorkflowRunRequesterAccountId } from './heldWorkflowStepSession';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { lookupSessionsByTags } from '@/session/transport/http/sessionsHttp';
import { findKeptScopedWorkflowStepSession } from '@/daemon/sessionRegistry';
import { admitEnrolledStepSessionCalls, isEnrolledRunCredentials } from './enrolledStepSession';
import { stopsWorkflowOwnedWork, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import type { WorkflowInvocationRecoveryObservation } from './recovery';
import { classifyWorkflowSessionInputResult, followWorkflowSessionInputContinuation, isWorkflowSessionInputUsageLimit, observeWorkflowDetachedExecutionRunInput, observeWorkflowSessionInputResult, projectWorkflowSessionInputStopFailure, readWorkflowDetachedRunKeyRefusal, resolveWorkflowDetachedExecutionRunInputTurn, workflowRuntimeFailureKind, type ReadWorkflowSessionInputContinuation, type WorkflowSessionInputObservation } from './stepExecution';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readForgottenRunEnd, observeWorkflowDetachedRunRecovery } from './detachedRunRecovery';
import { createWorkflowObservationClock, type WorkflowObservationClock } from './workflowDeadline';
import { readWorkflowActionApprovalSettlement } from './actionApproval';
import { isWorkflowInlineAccountReadWithoutResult } from './actionReadRecovery';
import { parseQualifiedPluginActionId, readPluginActionFailureAuthorPayload } from '@happier-dev/protocol/plugins/actions/invocation';
import { isPluginErrorData } from '@happier-dev/protocol/plugins/errors';
import { WorkflowMachineCommandOutputV1Schema } from '@happier-dev/protocol/workflows/stepActionsV1';
import { isWorkflowExecutionRunStartAndWaitV1, readWorkflowActionOutputRefusalV1, readWorkflowDirectMessageSession } from '@happier-dev/protocol/workflows/workflowActionOutputRefusalV1';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { deriveWorkflowSessionInputLocalIdV2, SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { isSessionStopConfirmed } from '@happier-dev/protocol/sessions/control/contract';
import { readWorkflowSessionMachine } from './sessionInputRecoveryTransport';
import { resolveWorkflowAuthorizedSession, type WorkflowAuthorizedSession, type WorkflowSessionAuthorizationHeaders } from './authorizedSession';
import { deriveWorkflowSessionCreationTag } from './workflowSessionStartup';
import { isWorkflowEmptyPoolStartupFailure, readFailedWorkflowSessionStartup, readRetainedWorkflowSessionStartupFailure, readWorkflowSessionStartupError } from './workflowSessionStartupFailure';
import { resolveRetainedConversation, WorkflowSessionCompositionError } from './workflowConversation';
import { hasLostWorkflowActionOperation, LOST_ACTION_OPERATION_CODE, readWorkflowActionOperationSnapshot } from './actionOperationObservation';

type WorkflowInvocationRecoveryEvidence = Awaited<ReturnType<NonNullable<WorkflowAccountRunActionDeps['observeRecovery']>>>;

function failedOperationObservation(operation: ActionOperationSnapshotV1, sessionStartup: boolean): WorkflowInvocationRecoveryObservation {
  const startup = sessionStartup ? readWorkflowSessionStartupError(operation) : undefined;
  if (startup && !(startup instanceof WorkflowSessionCompositionError)) return { kind: 'unresolved', code: startup.code };
  const message = startup && startup.message !== startup.code ? startup.message : operation.error?.error;
  return { kind: 'failed', code: startup?.code ?? operation.error?.errorCode ?? 'action_operation_failed',
    ...(startup?.failureCause ?? operation.error?.failureCause
      ? { failureCause: startup?.failureCause ?? operation.error?.failureCause } : {}),
    ...(startup?.runtimeIssueV1 ? { runtimeIssueV1: startup.runtimeIssueV1 } : {}),
    ...(startup?.details ? { reasonDetails: startup.details } : {}),
    ...(message ? { message } : {}) };
}

type RecoveryActionExecutor = Readonly<{
  execute: (
    actionId: 'execution.run.get' | 'execution.run.stop' | 'execution.run.wait' | 'approval.request.get',
    input: Readonly<{ sessionId: string | null; runId: string; includeStructured?: boolean; waitForOutput?: ActionCompletionRun['observation'] }> | Readonly<{ artifactId: string }>,
    context: Readonly<{ surface: 'agent'; authority: 'account_automation'; executionRunTargetMachineId: string; signal?: AbortSignal }>,
  ) => Promise<Readonly<{ ok: true; result: unknown }> | Readonly<{ ok: false; errorCode: string }>>;
}>;

/** An enrolled Run uses its kept start. For an observed account wait, reuse the exact Session already opened by this invocation. */
export function createWorkflowSessionInputStopTargetResolver(params: Readonly<{
  credentials: StoredCredentials; machineId: string | undefined;
}>) {
  let observedSession: ResolvedSessionTransportTarget | undefined;
  const readOwner = (sessionId: string) =>
    readWorkflowSessionMachine(observedSession?.sessionId === sessionId ? observedSession : undefined, params.credentials);
  return {
    remember: (target: ResolvedSessionTransportTarget) => { observedSession = target; },
    readOwner,
    resolve: async (sessionId: string, failureIssue?: SessionRuntimeIssueV1): Promise<
      Pick<Parameters<typeof cancelSessionInput>[0], 'resolvedSessionTarget'> | null
    > => {
      if (isEnrolledRunCredentials(params.credentials)) return {};
      if (!params.machineId) return null;
      const authorized = await resolveWorkflowAuthorizedSession({ ...params, sessionId,
        ...(failureIssue ? { machineId: readOwner(sessionId)?.machineId ?? params.machineId } : {}),
        ...(failureIssue && observedSession?.sessionId === sessionId ? { observedSession: observedSession.rawSession } : {}),
      });
      return authorized ? { resolvedSessionTarget: authorized.target } : null;
    },
  };
}

/** Recover the Session committed by an admitted startup, using its original requester's authority. */
export async function findCommittedWorkflowStartupSession(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverIdentityId?: string;
  machineId: string;
  runId: string;
  creationKey: string;
  signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
}>): Promise<string | null> {
  const { credentials, serverId, runId, creationKey, machineId, signal } = params;
  const { heldWorkflowRun } = credentials;
  if (heldWorkflowRun) {
    // Restricted birth uses the approved spawn's tag. The kept Run already owns the exact Session id.
    const runDataKey = decodeBase64(heldWorkflowRun.birth.runDataKey);
    const sessionId = deriveHeldWorkflowStepSessionId(runDataKey, creationKey);
    runDataKey.fill(0);
    if (isEnrolledRunCredentials(credentials)) {
      return await admitEnrolledStepSessionCalls({ credentials, sessionId }) ? sessionId : null;
    }
    let unavailable: WorkflowConversationUnavailableDetailsV1 | undefined;
    const authorized = await resolveWorkflowAuthorizedSession({ credentials,
      sessionId, machineId, creationKey, homeReadConnection: params.homeReadConnection, ...(signal ? { signal } : {}), onUnavailable: details => { unavailable = details; } });
    if (authorized) return sessionId;
    if (unavailable?.observed?.kind === 'unavailable' && unavailable.observed.ids?.includes('session_not_found')) return null;
    throw new Error('workflow_startup_discovery_unavailable');
  }
  if (credentials.pressedWorkflowRun) {
    const kept = await findKeptScopedWorkflowStepSession({ ...credentials.pressedWorkflowRun, creationKey });
    if (!kept) return null;
    return await admitEnrolledStepSessionCalls({ credentials, sessionId: kept.sessionId, creationKey }) ? kept.sessionId : null;
  }
  const tag = deriveWorkflowSessionCreationTag(params.serverIdentityId ?? serverId, runId, creationKey);
  const found = await exchangeAfterHomeReconnect(params.homeReadConnection, signal, () =>
    lookupSessionsByTags({ token: credentials.token, tags: [tag], ...(signal ? { signal } : {}) }));
  if (found.state !== 'available' || found.sessions.length > 1) throw new Error('workflow_startup_discovery_unavailable');
  const session = found.sessions[0];
  if (!session) return null;
  const authorized = await resolveWorkflowAuthorizedSession({ credentials,
    sessionId: session.id, machineId, sessionCreationTag: tag, creationKey, homeReadConnection: params.homeReadConnection, ...(signal ? { signal } : {}) });
  if (!authorized) throw new Error('workflow_startup_discovery_unavailable');
  return session.id;
}

const verifiedConversationAuthorizations = new WeakMap<
  WorkflowSessionConversation,
  Readonly<{ credentials: StoredCredentials; authorized: WorkflowAuthorizedSession }>
>();

function sameAuthorizedCredentials(left: StoredCredentials, right: StoredCredentials): boolean {
  if (left === right) return true;
  if (left.token !== right.token) return false;
  const leftEnc = left.encryption;
  const rightEnc = right.encryption;
  if (leftEnc === rightEnc) return true;
  if (!leftEnc || !rightEnc || leftEnc.type !== rightEnc.type) return false;
  if (leftEnc.type === 'legacy' && rightEnc.type === 'legacy') {
    return Buffer.from(leftEnc.secret).equals(Buffer.from(rightEnc.secret));
  }
  if (leftEnc.type === 'dataKey' && rightEnc.type === 'dataKey') {
    return Buffer.from(leftEnc.publicKey).equals(Buffer.from(rightEnc.publicKey))
      && Buffer.from(leftEnc.machineKey).equals(Buffer.from(rightEnc.machineKey));
  }
  return false;
}

/**
 * Consumes the single-use verified Session authorization carried from prepare() to materialize().
 * Fails closed (returns null) on credential/Account mismatch, identity mismatch, or second use.
 */
export function consumeVerifiedWorkflowSessionAuthorization(
  conversation: WorkflowSessionConversation,
  expected: Readonly<{ credentials: StoredCredentials; sessionId: string; machineId: string }>,
): WorkflowAuthorizedSession | null {
  const entry = verifiedConversationAuthorizations.get(conversation);
  if (!entry) return null;
  verifiedConversationAuthorizations.delete(conversation);
  if (!sameAuthorizedCredentials(entry.credentials, expected.credentials)) return null;
  if (entry.authorized.target.sessionId !== expected.sessionId
    || entry.authorized.target.rawSession.id !== expected.sessionId
    || entry.authorized.machineId !== expected.machineId) {
    return null;
  }
  return entry.authorized;
}

/** Authorized owner metadata supplies identity and applied Session state, never list presentation. */
export async function resolveWorkflowSessionConversation(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  machineId?: string;
  signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
  resolveAuthorizationHeaders?: WorkflowSessionAuthorizationHeaders;
  onUnavailable?: (details: WorkflowConversationUnavailableDetailsV1) => void;
}>): Promise<WorkflowSessionConversation | null> {
  const authorized = await resolveWorkflowAuthorizedSession(params);
  if (!authorized) return null;
  const conversation = projectAuthorizedWorkflowSessionConversation(authorized, params.onUnavailable);
  if (conversation) verifiedConversationAuthorizations.set(conversation, { credentials: params.credentials, authorized });
  return conversation;
}

function projectAuthorizedWorkflowSessionConversation(
  authorized: WorkflowAuthorizedSession,
  onUnavailable?: Parameters<typeof resolveWorkflowSessionConversation>[0]['onUnavailable'],
): WorkflowSessionConversation | null {
  const { target, metadata } = authorized;
  const directory = resolveSessionWorkspaceRootForMachine({
    metadata, machineId: authorized.machineId, candidatePath: typeof metadata.path === 'string' ? metadata.path : '',
  }).machinePath;
  if (!directory.trim()) {
    onUnavailable?.({ code: 'workflow_conversation_unavailable', reason: 'workspace_unavailable',
      expected: { kind: 'object' }, observed: { kind: 'unset' } });
    return null;
  }
  const backend = resolveBackendTargetFromSessionMetadata(metadata);
  const declaredTarget = backend ? parseBackendTargetKeyV2(buildBackendTargetKeyV2(backend)) : null;
  const agentTarget = declaredTarget?.kind === 'agent' ? declaredTarget : undefined;
  const selection: Record<string, unknown> = {};
  // Reuse the portable selection schema and field inventory. Metadata-only
  // fields and secrets never become a Workflow witness.
  for (const field of WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS) {
    if (metadata[field] === undefined) continue;
    const parsed = createStoredReadSchema(WorkflowSessionAuthoringSelectionSchema.shape[field]).safeParse(metadata[field]);
    if (parsed.success) selection[field] = parsed.data;
  }
  if (agentTarget) selection.agentTarget = agentTarget;
  const modes = readSessionModesMetadata(metadata);
  // The mode somebody chose. What the Agent runs in travels beside it as `sessionModes`.
  const chosenModeId = readAcpSessionModeIntentFromMetadata(metadata)?.modeId;
  if (chosenModeId) selection.acpSessionModeId = chosenModeId;
  else delete selection.acpSessionModeId;
  const config = createStoredReadSchema(SessionOwnerCompatibilityViewV1Schema.shape.sessionConfigOptionsV1).safeParse(metadata.sessionConfigOptionsV1 ?? metadata.acpConfigOptionsV1);
  // Reuse compares the retained launch configuration that Session Pending will
  // carry into the next input. Native Agents may publish models without an ACP
  // config catalog; absence of that optional catalog must not erase this intent.
  const configIntent = resolveSessionConfigOptionOverridesFromMetadataSnapshot({ metadata });
  if (configIntent.length > 0) {
    selection.sessionConfigOptionOverrides = {
      v: 1, updatedAt: Math.max(...configIntent.map(option => option.updatedAt)),
      overrides: Object.fromEntries(configIntent.map(option => [option.configId, {
        updatedAt: option.updatedAt, value: option.valueId,
      }])),
    };
  }
  if (config.success && config.data && config.data.agentId === backend?.backendId) {
    selection.sessionConfigOptionOverrides = {
      v: 1, updatedAt: config.data.updatedAt,
      overrides: Object.fromEntries(config.data.configOptions.map((option) => [option.id, {
        updatedAt: config.data!.updatedAt, value: option.currentValue,
      }])),
    };
  }
  // Pending capability intent is not applied runtime state; its existing owner retains
  // the exact applied selection when a restart is required.
  selection.capabilitySelection = readAppliedSessionCapabilitySelectionFromMetadataV1(metadata);
  const { snapshot, spawnOptions } = resolveSessionRuntimeSnapshot({
    incomingOptions: { existingSessionId: target.sessionId, directory },
    persistedMetadata: metadata,
  });
  const { permissionMode, modelSelection, teamModelSelection, connectedServices, teamCredentialBindings } = snapshot;
  if (spawnOptions.modelSelection) selection.modelSelection = spawnOptions.modelSelection;
  if (connectedServices) selection.connectedServices = connectedServices;
  const sessionRoles = readSessionRolesV1(metadata);
  const projectKey = readSessionProjectKeyProjection(target.rawSession);
  return {
    sessionId: target.sessionId, machineId: authorized.machineId, directory,
    ...(projectKey === undefined ? {} : { projectKey }),
    ...(target.rawSession.origin ? { origin: target.rawSession.origin } : {}),
    ...(target.rawSession.workDepth === undefined ? {} : { workDepth: target.rawSession.workDepth }),
    ...(agentTarget ? { agentTarget } : {}),
    runtimeSelection: WorkflowSessionAuthoringSelectionSchema.parse(selection),
    ...(modes && modes.agentId === backend?.backendId ? { sessionModes: modes } : {}),
    ...(sessionRoles ? { sessionRoles } : {}),
    runtimeSnapshot: { permissionMode, modelSelection, teamModelSelection, teamCredentialBindings },
  };
}

/** Exact native facts; the Protocol owner decides which controls they permit. */
export async function observeWorkflowInvocationRecoveryEvidence(params: Readonly<{
  runId: string;
  invocationRecordId?: string;
  credentials: StoredCredentials;
  operationContext?: SavedSecretOperationContextV1;
  readRetainedSessionSelection?: Parameters<NonNullable<WorkflowAccountRunActionDeps['observeRecovery']>>[0]['readRetainedSessionSelection'];
  /** Null for a Run that no Machine ran. */
  machineId: string | null;
  progress: WorkflowProgressEnvelopeV1;
  includeRequesterFailureCause?: true;
  getRun: (request: Readonly<{ runId: string; includeStructured: false }>,
    scope?: Readonly<{ sessionId: string | null; machineId: string | null }>) => Promise<unknown>;
  getOperation?: (operation: ActionCompletionOperation) => Promise<unknown>;
  findStartupSession?: (identity: WorkflowStartupIdentity) => Promise<string | null>;
  serverIdentityId?: string;
  getWorkflow?: (runId: string) => Promise<unknown>;
  getApproval?: (artifactId: string) => Promise<unknown>;
  inspectContinuation?: (machineId: string, input: Readonly<{
    sessionId: string; selection: SessionAgentTransitionSelectionV1; includeResumeEligibility?: true;
  }>) => Promise<unknown>;
  signal?: AbortSignal;
}>): Promise<WorkflowInvocationRecoveryEvidence> {
  const unavailable: WorkflowInvocationRecoveryEvidence = {
    activity: 'unknown', canReattach: false, canContinueConversation: false,
  };
  // A Run that is gone can't be read again; what was recorded about its end still holds.
  const runUnavailable: WorkflowInvocationRecoveryEvidence = params.progress.uncertainPriorEffects?.activity === 'stopped'
    ? { ...unavailable, activity: 'not_active' } : unavailable;
  const execution = params.progress.execution;
  if (hasLostWorkflowActionOperation(params.progress)) return unavailable;
  const startupIdentity = params.progress.blockKind === 'step' && params.invocationRecordId
    ? readWorkflowStartupIdentity({ ...params, invocationRecordId: params.invocationRecordId }) : undefined;
  const observeCommittedStartup = async (): Promise<WorkflowInvocationRecoveryEvidence> => {
    if (!startupIdentity?.recorded || !params.invocationRecordId || !params.findStartupSession) return unavailable;
    const sessionId = await params.findStartupSession(startupIdentity);
    if (!sessionId) return unavailable;
    return await observeWorkflowInvocationRecoveryEvidence({ ...params, progress: { ...params.progress,
      execution: workflowStartupSessionExecution(params.runId, params.invocationRecordId, sessionId),
    } });
  };
  if (execution?.kind === 'session_ready') return { activity: 'not_active', canReattach: true, canContinueConversation: false };
  try {
    if (!execution) {
      // Pool admission refused this step before it could deliver input or start a Session.
      if (params.progress.blockKind === 'step' && params.progress.reason?.code === POOL_WITHOUT_ACCOUNT
        && params.progress.workspace?.sessionCreationKey === undefined) {
        return { ...unavailable, activity: 'not_active' };
      }
      return await observeCommittedStartup();
    }
    if (execution.kind === 'action') {
      const reason = params.progress.reason;
      if (params.progress.blockKind === 'step' && reason?.code === POOL_WITHOUT_ACCOUNT) {
        const accountId = readWorkflowRunRequesterAccountId(params.credentials);
        const failed = accountId ? readFailedWorkflowSessionStartup(execution, accountId) : undefined;
        if (failed && isWorkflowEmptyPoolStartupFailure(readWorkflowSessionStartupError(failed))) {
          return { ...unavailable, activity: 'not_active' };
        }
      }
      const failedInlineAction = params.progress.blockKind === 'action' && reason !== undefined
        && !execution.awaitedRuns?.length && !execution.awaitedOperations?.length && !execution.awaitedWorkflows?.length;
      const startAndWait = failedInlineAction && isWorkflowExecutionRunStartAndWaitV1(execution.actionId, execution.input);
      if (startAndWait) {
        const receipt = ExecutionRunStartResponseAnswerSchema.safeParse(params.progress.result);
        if (receipt.success) {
          const { wait } = receipt.data;
          if (wait?.ok && wait.status !== 'running') return { ...unavailable, activity: 'not_active' };
          // A failed wait can still have accepted a child, including after approval settled.
          const sessionId = receipt.data.sessionId === undefined ? execution.input.sessionId : receipt.data.sessionId;
          if (sessionId !== null && typeof sessionId !== 'string') return unavailable;
          const runId = receipt.data.runId;
          const machineId = receipt.data.machineId ?? params.progress.workspace?.descriptor?.machineId ?? params.machineId;
          const observed = ExecutionRunGetResponseAnswerSchema.safeParse(await params.getRun({ runId, includeStructured: false }, { sessionId, machineId }));
          if (!observed.success || observed.data.run.runId !== runId) return unavailable;
          return { ...unavailable, activity: observed.data.run.status === 'running' ? 'active' : 'not_active' };
        }
        if (readExecutionRunStartRunCreation(params.progress.result) === 'noRunCreated') {
          return { ...unavailable, activity: 'not_active' };
        }
      }
      const approval = await readWorkflowActionApprovalSettlement({ runId: params.runId, execution,
        read: async artifactId => await params.getApproval?.(artifactId) });
      if (approval?.kind === 'outcome_uncertain' || (startAndWait && approval?.kind === 'completed')) return unavailable;
      if (approval) return { activity: approval.kind === 'unresolved' ? 'unknown' : 'not_active',
        canReattach: approval.kind !== 'unresolved' || approval.code === 'approval_required', canContinueConversation: false };
      if (failedInlineAction) {
        const preEffectRefusal = ActionExecuteFailureSchema.safeParse(execution.output);
        if (preEffectRefusal.success && preEffectRefusal.data.errorCode === reason.code
          && preEffectRefusal.data.effectAttempted === false) {
          return { activity: 'not_active', canReattach: false, canContinueConversation: false };
        }
        if (startAndWait) return unavailable;
        // The Action answered with its owner's own refusal, so nothing of this attempt still works.
        const refusal = readWorkflowActionOutputRefusalV1(execution.actionId, params.progress.result, execution.input);
        if (refusal && refusal.lifecycle === undefined && refusal.code === reason.code) {
          return { activity: 'not_active', canReattach: false, canContinueConversation: false };
        }
      }
      const refusal = params.progress.result;
      if (parseQualifiedPluginActionId(execution.actionId) && isPluginErrorData(refusal)
        && refusal.code === reason?.code && readPluginActionFailureAuthorPayload(refusal).effectAttempted === false) {
        // A settled contributed Action explicitly refused before its effect.
        return { activity: 'not_active', canReattach: false, canContinueConversation: false };
      }
      if (params.progress.blockKind === 'action' && execution.actionId === 'machines.command.run'
        && reason?.code === 'command_failed') {
        const command = WorkflowMachineCommandOutputV1Schema.safeParse(params.progress.result);
        // The retained positive exit proves the process ended even when
        // progress timing is absent. A -1 dispatch refusal proves no such exit.
        if (command.success && command.data.exitCode > 0) {
          return { activity: 'not_active', canReattach: false, canContinueConversation: false };
        }
      }
      if (params.progress.blockKind === 'action' && reason?.code === 'action_failed'
        && isWorkflowInlineAccountReadWithoutResult(execution)) {
        return { activity: 'not_active', canReattach: false, canContinueConversation: false };
      }
      if (params.progress.blockKind === 'action'
        && execution.actionId === SESSION_AGENT_READINESS_CHILDREN_V1.acquire.action
        && reason?.code === 'native_effect_failed') {
        const install = MachinesAgentsInstallInputSchema.safeParse(execution.input);
        const receipt = DaemonAgentInstallStartResponseSchema.safeParse({
          ok: false, errorCode: reason.code, error: reason.message ?? reason.code, details: params.progress.result,
        });
        // A finite installer's retained terminal receipt proves the job stopped.
        if (install.success && install.data.waitForTerminal === true && receipt.success && !receipt.data.ok
          && receipt.data.errorCode === 'native_effect_failed' && receipt.data.details.outcome.kind === 'failed') {
          return { activity: 'not_active', canReattach: false, canContinueConversation: false };
        }
      }
      if (params.progress.blockKind === 'action' && isMachineSetupOperationActionIdV1(execution.actionId)
        && execution.awaitedOperations?.length === 1) {
        const [target] = execution.awaitedOperations;
        const receipt = ActionOperationCompletionOutputV1Schema.safeParse(params.progress.result);
        const operation = receipt.success ? receipt.data.operation : undefined;
        // The Workflow already retained this exact finite settlement. Another Machine read
        // cannot make the same failed operation active again.
        if (operation?.state === 'failed' && operation.operationId === target.operationId
          && operation.scope.machineId === target.machineId && operation.actionId === execution.actionId
          && operation.requestId === execution.actionRequestId && operation.error?.errorCode === reason?.code) {
          return { activity: 'not_active', canReattach: true, canContinueConversation: false };
        }
      }
      if (execution.awaitedOperations?.length && params.getOperation) {
        const { awaitedOperations } = execution;
        const isStartup = params.progress.blockKind === 'step' && execution.actionId === 'session.spawn_new';
        const startupMachineId = startupIdentity?.machineId ?? params.progress.workspace?.descriptor?.machineId ?? params.machineId;
        if (isStartup && (startupIdentity?.recorded && execution.actionRequestId !== startupIdentity.creationKey
          || awaitedOperations.some(target => target.machineId !== startupMachineId))) return unavailable;
        const accountId = isStartup ? readWorkflowRunRequesterAccountId(params.credentials) ?? undefined : undefined;
        const raws = await Promise.all(awaitedOperations.map(target => params.getOperation!(target))).catch(error => {
          if (!isStartup || awaitedOperations.length !== 1) throw error;
          params.signal?.throwIfAborted();
          return null;
        });
        if (!raws) return await observeCommittedStartup();
        const snapshots = raws.map((raw, index) => readWorkflowActionOperationSnapshot(raw, awaitedOperations[index]!, {
          actionId: execution.actionId, ...(isStartup ? { startupRequestId: execution.actionRequestId, startupAccountId: accountId } : {}),
        }));
        if (isStartup && snapshots.length === 1 && !snapshots[0]) {
          const output = execution.output;
          // A retained terminal failure belongs to the exact original operation.
          const failed = readRetainedWorkflowSessionStartupFailure(output && typeof output === 'object' && !Array.isArray(output)
            && 'operation' in output ? output.operation : undefined, awaitedOperations[0]!, execution.actionRequestId, accountId);
          if (!failed) return await observeCommittedStartup();
          snapshots[0] = failed;
        }
        if (snapshots.some(snapshot => snapshot === null)) return unavailable;
        return { activity: snapshots.some(snapshot => snapshot?.state === 'running') ? 'active'
          : snapshots.some(snapshot => snapshot?.state === 'accepted') ? 'unknown' : 'not_active',
          canReattach: true, canContinueConversation: false };
      }
      if (execution.awaitedWorkflows?.length) {
        if (!params.getWorkflow) return unavailable;
        const snapshots = await Promise.all(execution.awaitedWorkflows.map(async target => {
          const parsed = WorkflowRunGetResultV1Schema.safeParse(await params.getWorkflow!(target.runId));
          return parsed.success && parsed.data.run.id === target.runId ? parsed.data.run : undefined;
        }));
        if (snapshots.some(snapshot => snapshot === undefined)) return unavailable;
        return { activity: snapshots.some(snapshot => snapshot && !isTerminalAutomationRunStateV3(snapshot.state)) ? 'active' : 'not_active',
          canReattach: true, canContinueConversation: false };
      }
      if (!execution.awaitedRuns?.length) return unavailable;
      const snapshots = await Promise.all(execution.awaitedRuns.map(async (run) => {
        const parsed = ExecutionRunGetResponseAnswerSchema.safeParse(await params.getRun({ runId: run.runId, includeStructured: false }));
        return parsed.success && parsed.data.run.runId === run.runId ? parsed.data : undefined;
      }));
      if (snapshots.some((snapshot) => snapshot === undefined)) return runUnavailable;
      return { activity: snapshots.some((snapshot) => snapshot?.run.status === 'running') ? 'active' : 'not_active',
        canReattach: true, canContinueConversation: false };
    }
    if (execution.kind === 'detached_run') {
      const parsed = ExecutionRunGetResponseAnswerSchema.safeParse(await params.getRun({ runId: execution.runId, includeStructured: false }));
      if (!parsed.success || parsed.data.run.runId !== execution.runId) return runUnavailable;
      const nativeRun = parsed.data.run;
      const turn = resolveWorkflowDetachedExecutionRunInputTurn(nativeRun, execution.runId, execution.localInputId);
      const requesterFailureCause = params.includeRequesterFailureCause && turn?.state === 'failed'
        ? readWorkflowDetachedRunKeyRefusal(turn.error ?? undefined) : undefined;
      return {
        ...(requesterFailureCause ? { requesterFailureCause } : {}),
        activity: turn ? turn.state === 'active' ? 'active' : 'not_active' : 'unknown',
        // An answer the usage limit ended stays as it is: only a new attempt goes on.
        canReattach: turn !== null
          && !(turn.state === 'failed' && workflowRuntimeFailureKind((turn.error ?? nativeRun.error)?.runtimeIssueV1) === 'needs_attention'),
        // This is the loaded retained runtime's declaration, not a saved resume
        // handle or a guess based on intent/status/Agent id.
        canContinueConversation: nativeRun.lifecycle?.state === 'current'
          && nativeRun.interaction?.capabilities.delivery.includes('newTurn') === true,
      };
    }
    const machineId = params.progress.workspace?.descriptor?.machineId;
    if (!machineId) return unavailable;
    let sessionNotFound = false;
    const authorized = await resolveWorkflowAuthorizedSession({ credentials: params.credentials, machineId,
      sessionId: execution.sessionId, exact: true,
      onUnavailable: ({ observed }) => {
        sessionNotFound = observed.kind === 'unavailable' && observed.ids?.[0] === 'session_not_found';
      },
      ...(params.signal ? { signal: params.signal } : {}) });
    if (!authorized) {
      // The detail read also hides Sessions the requester lost access to. Only
      // Home's physical deletion fact proves the recorded Session is gone.
      if (sessionNotFound && await hasPhysicalSessionDeletion({ token: params.credentials.token,
        sessionId: execution.sessionId, ...(params.signal ? { signal: params.signal } : {}) })) {
        return { ...unavailable, activity: 'not_active' };
      }
      return unavailable;
    }
    const observed = await observeWorkflowSessionInputResult({ credentials: params.credentials,
      sessionId: execution.sessionId, localId: execution.localInputId, snapshotAtMs: Date.now(),
      resolvedSessionTarget: authorized.target,
      ...(params.signal ? { signal: params.signal } : {}) });
    if (!observed.ok || observed.sessionId !== execution.sessionId || observed.localId !== execution.localInputId) return unavailable;
    const result = classifyWorkflowSessionInputResult(observed.result, observed.replyOutcome);
    const evidence: WorkflowInvocationRecoveryEvidence = {
      // A settled input whose result is unavailable (needs attention) is not running; only a pending one is unobserved.
      activity: result.kind === 'pending' ? 'unknown' : 'not_active',
      canReattach: !('runtimeIssueV1' in result && workflowRuntimeFailureKind(result.runtimeIssueV1) === 'needs_attention'),
      canContinueConversation: false,
    };
    try {
      const { target, metadata } = authorized;
      if (result.kind === 'pending' || target.rawSession.archivedAt != null) return evidence;
      if (params.readRetainedSessionSelection) {
        const requested = await params.readRetainedSessionSelection();
        const conversation = projectAuthorizedWorkflowSessionConversation(authorized);
        if (!requested || !conversation) return evidence;
        resolveRetainedConversation({ ...requested, runId: params.runId }, conversation);
      }
      const { inspectSessionContinuations, resolveSessionContinuationCurrentAgentId } = await import('@/session/agentTransition/sessionContinuationInspection');
      const continuationAgentId = resolveSessionContinuationCurrentAgentId(metadata);
      const agentId = resolveAgentIdFromSessionMetadata(metadata);
      if (!agentId || !continuationAgentId) return evidence;
      const selection = { v: 1 as const, agentId: continuationAgentId };
      const runtimeIssue = 'runtimeIssueV1' in result ? result.runtimeIssueV1 : undefined;
      // The exact input can record an exit before the Home clears active. Its exit
      // evidence applies until the Session metadata records a later process start.
      const exited = runtimeIssue !== undefined && (runtimeIssue.source === 'agent_process_exit'
        || runtimeIssue.source === 'agent_process_exit_after_switch' || runtimeIssue.code === SESSION_HOST_LOST_TURN_ISSUE_CODE);
      const restarted = exited && metadata.lifecycleState === 'running'
        && typeof metadata.lifecycleStateSince === 'number' && metadata.lifecycleStateSince > runtimeIssue.occurredAt;
      const stopped = readSessionAwarenessProcessTerminalStateV1({
        lifecycleStateReason: target.rawSession.lifecycleStateReason,
        metadataLifecycleState: typeof metadata.lifecycleState === 'string' ? metadata.lifecycleState : undefined,
      }) === 'stopped' || (exited && !restarted);
      const live = target.rawSession.active === true && !stopped;
      const configured = readLegacyConfiguredAcpBackendId(continuationAgentId) !== null;
      const requiresConfiguredResume = configured && !live;
      if (!live && !buildInactiveSessionResumeSnapshot({
        sessionId: execution.sessionId, rawSession: target.rawSession, metadata,
      })?.snapshot.vendorResumeId) return evidence;
      const resumeRequest = requiresConfiguredResume ? { includeResumeEligibility: true as const } : {};
      // The roster describes the contribution. Cold Custom ACP eligibility comes from the exact saved definition.
      const canDeliverFollowUp = (capabilities: { delivery: readonly string[]; open: readonly string[] } | null | undefined) =>
        capabilities?.delivery.includes('newTurn') === true
          && (live || requiresConfiguredResume || capabilities.open.includes('resume'));
      if (params.credentials.heldWorkflowRun && machineId === params.machineId) {
        // The Run already opened this Session's recorded facts. It has no Account owner key for a second inspection.
        const catalog = readAgentCatalogSnapshot().agentDefinitionsById;
        const routingId = resolveAgentRoutingId(agentId, catalog.values());
        const capabilities = routingId === null ? null : readAgentSessionCapabilities(catalog.get(routingId)?.richDefinition?.definition);
        if (!canDeliverFollowUp(capabilities) || (!params.operationContext && configured)) return evidence;
        const { inspections } = await inspectSessionContinuations({
          credentials: params.credentials, sourceMetadata: metadata, ...resumeRequest,
          request: { v: 1, sourceSessionId: execution.sessionId, selections: [selection] },
          ...(params.operationContext ? { operationContext: params.operationContext } : {}),
          ...(params.signal ? { signal: params.signal } : {}),
        });
        const inspection = inspections[0];
        return { ...evidence, canContinueConversation: inspection?.type === 'available'
          && (!requiresConfiguredResume || inspection.canResumeConfiguredSession === true) };
      }
      if (!params.inspectContinuation) return evidence;
      const request = { credentials: params.credentials, machineId, requireCurrentMachine: true,
        ...(params.signal ? { signal: params.signal } : {}) };
      const [inspectedRaw, describedRaw] = await Promise.all([
        params.inspectContinuation(machineId, { sessionId: execution.sessionId,
          selection, ...resumeRequest }),
        callExactMachineRpc({ ...request,
          method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, request: { machineId, selection: 'agents' },
        }),
      ]);
      const inspected = SESSION_AGENT_TRANSITION_ACTION_OUTPUT_SCHEMAS[SESSION_CONTINUATION_INSPECT_ACTION_ID_V1].safeParse(inspectedRaw);
      if (!inspected.success || inspected.data.status !== 'answered' || inspected.data.inspection.type !== 'available') return evidence;
      const described = DaemonContributionRegistryProjectionDescribeResponseSchema.safeParse(describedRaw);
      const capabilities = described.success ? described.data.projection.agentsById[agentId]?.capabilities?.sessions : undefined;
      return { ...evidence, canContinueConversation: canDeliverFollowUp(capabilities)
        && (!requiresConfiguredResume || inspected.data.inspection.canResumeConfiguredSession === true) };
    } catch {
      // Losing capability inspection does not erase exact settled-input proof.
      return evidence;
    }
  } catch {
    return execution?.kind === 'detached_run' || execution?.kind === 'action' && execution.awaitedRuns?.length ? runUnavailable : unavailable;
  }
}

/** Adds an ended child Run's total. One that can't be read stays unknown and never holds up the result. */
export async function withEndedWorkflowRunUsage(run: WorkflowRunSummaryV1, read: () => Promise<unknown>): Promise<WorkflowRunSummaryV1> {
  const total = WorkflowRunGetResultV1Schema.safeParse(await read().catch(() => null));
  return total.success && total.data.usage ? { ...run, usageSummary: total.data.usage } : run;
}

type WorkflowStartupIdentity = Readonly<{
  machineId: string;
  runId: string;
  creationKey: string;
  recorded: boolean;
  serverIdentityId?: string;
  signal?: AbortSignal;
}>;

function readWorkflowStartupIdentity(input: Readonly<{
  progress: WorkflowProgressEnvelopeV1;
  runId: string;
  invocationRecordId: string;
  machineId: string | null;
  serverIdentityId?: string;
  signal?: AbortSignal;
}>): WorkflowStartupIdentity | undefined {
  const { workspace } = input.progress;
  const destination = workspace?.descriptor?.machineId;
  const machineId = destination ?? input.machineId;
  if (!machineId) return undefined;
  const recordedKey = destination ? workspace?.sessionCreationKey : undefined;
  return { machineId, runId: input.runId, recorded: recordedKey !== undefined,
    creationKey: recordedKey ?? readWorkflowStepSessionCreationKey(input.runId, input.invocationRecordId),
    ...(recordedKey !== undefined && machineId !== input.machineId && input.serverIdentityId
      ? { serverIdentityId: input.serverIdentityId } : {}),
    ...(input.signal ? { signal: input.signal } : {}) };
}

function workflowStartupSessionExecution(runId: string, invocationRecordId: string, sessionId: string) {
  return { kind: 'session' as const, sessionId, localInputId: deriveWorkflowSessionInputLocalIdV2({
    purpose: 'invocation', runId, invocationRecordId }) };
}

function classifyWorkflowInputCancellation(
  cancelled: Awaited<ReturnType<typeof cancelSessionInput>>,
): Extract<WorkflowInvocationRecoveryObservation, { kind: 'cancelled' | 'unresolved' }> {
  switch (cancelled.kind) {
    case 'wait_cancelled':
    case 'session_stopped': return { kind: 'cancelled', code: 'session_input_cancelled' };
    case 'pending_retired': return { kind: 'cancelled', code: 'session_input_pending_retired' };
    // Acknowledging a stop is not exact terminal evidence.
    case 'turn_cancel_requested': return { kind: 'unresolved', code: 'session_input_turn_cancel_requested' };
    case 'turn_cancel_refused':
    case 'turn_cancel_unavailable': return { kind: 'unresolved', code: cancelled.code };
  }
}

/** Observe the already admitted input without asking it for an answer. */
export function prepareWorkflowMessageDeliveryObservation(params: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  execution: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'action' }>;
  observeSession?: typeof observeWorkflowSessionInputResult;
  cancelSession?: typeof cancelSessionInput;
  signal?: AbortSignal;
}>) {
  const { execution } = params;
  const sessionId = readWorkflowDirectMessageSession(execution);
  if (!sessionId) return undefined;
  const parsed = SessionMessageSendResultV1Schema.safeParse(execution.output);
  if (!parsed.success || (parsed.data.status !== 'accepted' && parsed.data.status !== 'alreadyAccepted')) return undefined;
  const receipt = parsed.data;
  const { localId } = receipt;
  const observeSession = params.observeSession ?? observeWorkflowSessionInputResult;
  return async (options?: Readonly<{ snapshotAtMs?: number; cancel?: boolean }>): Promise<WorkflowInvocationRecoveryObservation> => {
    if (options?.cancel) {
      const cancel = params.cancelSession ?? cancelSessionInput;
      try {
        return classifyWorkflowInputCancellation(await cancel({
          credentials: params.credentials, sessionId, localId, onlyIfUnshared: true,
        }));
      } catch {
        return { kind: 'unresolved', code: 'session_input_cancel_unavailable' };
      }
    }
    const observed = await observeSession({ credentials: params.credentials, sessionId, localId,
      workflowDeliveryMachineId: params.machineId, signal: params.signal,
      ...(options?.snapshotAtMs !== undefined ? { snapshotAtMs: options.snapshotAtMs } : {}) });
    if (!observed.ok) {
      if (params.signal?.aborted) params.signal.throwIfAborted();
      return { kind: 'unresolved', code: observed.code };
    }
    const result = classifyWorkflowSessionInputResult(observed.result, observed.replyOutcome);
    const settlement = observed.blockedSend?.settlementResult;
    if (settlement?.status === 'held') return { kind: 'completed', result: projectNativeJsonValueForTransport(settlement) };
    if (settlement?.status === 'failed' && settlement.code === 'resume_failed') {
      const output = projectNativeJsonValueForTransport(settlement);
      const refusal = readWorkflowActionOutputRefusalV1(execution.actionId, output, execution.input);
      if (refusal) return { kind: 'failed', code: refusal.code, result: output, failureCause: refusal.failureCause };
    }
    if (result.kind === 'cancelled') {
      return { kind: 'cancelled', code: 'session_input_turn_cancelled' };
    }
    if (result.kind === 'pending') return { kind: 'unresolved', code: 'session_input_terminal_observation_unavailable' };
    return { kind: 'completed', result: projectNativeJsonValueForTransport(receipt) };
  };
}

/** Exact observation/stop adapter. It never sends, starts, or resolves a provider handle. */
export function createWorkflowInvocationRecoveryObserver(params: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  serverIdentityId?: string;
  actionExecutor: RecoveryActionExecutor;
  /** Rejoin the existing push-driven receipt observer without replaying the Action. */
  observeApproval?: (input: Readonly<{ artifactId: string; actionRequestId: string; actionId: string;
    machineId?: string; signal?: AbortSignal }>) => Promise<unknown>;
  now?: () => number;
  observeSession?: typeof observeWorkflowSessionInputResult;
  readInputContinuation?: ReadWorkflowSessionInputContinuation;
  cancelSession?: typeof cancelSessionInput;
  homeOrigin?: ReturnType<typeof import('./workflowRunStorageClient').createWorkflowHomeOriginInput>;
  observeRun?: typeof observeWorkflowDetachedExecutionRunInput;
  restoreWorkflowRunWait?: import('./detachedRunRecovery').RestoreWorkflowRunWait;
  nativeActionOperations?: Readonly<{
    findAction?: (execution: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'action' }>,
      options: Readonly<{ readClaimMachineId?: () => Promise<string | undefined>; signal?: AbortSignal }>) => Promise<Readonly<{
        kind: 'found'; target: ActionCompletionOperation; operation: ActionOperationSnapshotV1;
      }> | Readonly<{ kind: 'absent' }> | null>;
    findStartup?: (identity: WorkflowStartupIdentity) => Promise<Readonly<{
      kind: 'found'; target: ActionCompletionOperation; operation: ActionOperationSnapshotV1;
    }> | Readonly<{ kind: 'absent' }> | null>;
    findSession?: (identity: WorkflowStartupIdentity) => Promise<string | null>;
    get: (operation: ActionCompletionOperation, signal?: AbortSignal) => Promise<unknown>;
    cancel: (operation: ActionCompletionOperation, signal?: AbortSignal) => Promise<unknown>;
    wait: (operation: ActionCompletionOperation, signal?: AbortSignal) => Promise<unknown>;
  }>;
  nativeActionRuns?: Readonly<{
    get: (runId: string, signal?: AbortSignal, sessionId?: string) => Promise<unknown>;
    stop: (runId: string, signal?: AbortSignal, sessionId?: string) => Promise<unknown>;
    wait: (runId: string, signal?: AbortSignal, observation?: ActionCompletionRun['observation'], sessionId?: string) => Promise<unknown>;
  }>;
  nativeActionWorkflows?: Readonly<{
    get: (runId: string, signal?: AbortSignal, includeUsage?: boolean) => Promise<unknown>;
    cancel: (runId: string, expectedRevision: number, signal?: AbortSignal) => Promise<unknown>;
    wait: (runId: string, signal?: AbortSignal) => Promise<unknown>;
  }>;
}>) {
  const now = params.now ?? Date.now;
  const observeSession = params.observeSession ?? observeWorkflowSessionInputResult;
  const cancelSession = params.cancelSession ?? cancelSessionInput;
  const accountId = readWorkflowRunRequesterAccountId(params.credentials) ?? undefined;
  return async function observe(input: Readonly<{
    progress: import('@happier-dev/protocol').WorkflowProgressEnvelopeV1;
    run?: Readonly<{ id: string; state?: WorkflowRunSummaryV1['state'] }>;
    index?: Readonly<Pick<import('@happier-dev/protocol').WorkflowRunInvocationIndexV1, 'id' | 'lifecycle'>>;
    terminalParent: boolean;
    cancellationRequested: boolean;
    observationOnly?: boolean;
    readClaimMachineId?: () => Promise<string | undefined>;
    frozenActionContract?: WorkflowMaterializedLeafV1['actionContract'];
    signal?: AbortSignal;
  }>): Promise<WorkflowInvocationRecoveryObservation> {
    const { execution, poolCapacityWait, timing, workspace } = input.progress;
    // Stop overwrites the lifecycle index. The first admission leaves timing
    // in progress, while a Pool wait without startup correspondence proves
    // there is no startup to observe even if an earlier admission left timing.
    if (!input.observationOnly && input.cancellationRequested && input.progress.blockKind === 'step'
      && (poolCapacityWait || !timing) && !execution && workspace?.sessionCreationKey === undefined) {
      return { kind: 'cancelled', code: 'cancelled' };
    }
    const startupIdentity = input.run && input.index ? readWorkflowStartupIdentity({
      progress: input.progress, machineId: params.machineId, runId: input.run.id,
      invocationRecordId: input.index.id, serverIdentityId: params.serverIdentityId, signal: input.signal,
    }) : undefined;
    if (hasLostWorkflowActionOperation(input.progress)) return { kind: 'outcome_uncertain', code: LOST_ACTION_OPERATION_CODE };
    const stopCreatedSession = async (sessionId: string): Promise<WorkflowInvocationRecoveryObservation> => {
      if (!startupIdentity || !input.index) return { kind: 'unresolved', code: 'workflow_execution_correspondence_missing' };
      const heldRun = params.credentials.heldWorkflowRun;
      const enrolled = isEnrolledRunCredentials(params.credentials);
      if ((heldRun || enrolled) && startupIdentity.machineId !== params.machineId
        || heldRun && !isHeldWorkflowStepSession(heldRun, sessionId, startupIdentity.creationKey)) {
        return { kind: 'unresolved', code: 'workflow_startup_session_stop_unconfirmed' };
      }
      // Physical Stop cannot retire a durable queued input: it could otherwise
      // be delivered when this Session resumes. Fence the exact admitted input
      // first, including when its admission acknowledgement was lost.
      try {
        if (!enrolled || await admitEnrolledStepSessionCalls({ credentials: params.credentials, sessionId })) await discardPendingQueueV2Messages({ token: params.credentials.token, sessionId,
          localIds: [deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation',
            runId: startupIdentity.runId, invocationRecordId: input.index.id })], reason: 'session_input_cancelled' });
      } catch (error) {
        // Only this exact Pending owner's absence permits physical custody to
        // decide settlement. Denied access and ambiguous delivery stay pending.
        const body: unknown = isAxiosError(error) ? error.response?.data : undefined;
        if (!isAxiosError(error) || error.response?.status !== 404 || !body || typeof body !== 'object'
          || !('error' in body) || body.error !== 'not-found') {
          return { kind: 'unresolved', code: 'session_input_cancel_unavailable' };
        }
      }
      if (enrolled) {
        // A cold computer reads and writes no Session record at the Home. Only this daemon can have started this Session.
        const stopped = await stopDaemonSession(sessionId, { stopIntent: 'lifecycle_control' }).catch(() => null);
        return stopped && (stopped.status === 'not_found' || stopped.status !== 'not_sent' && isTerminalHostPhysicallyRetiredStopResult(stopped))
          ? { kind: 'cancelled', code: 'workflow_startup_session_stopped', execution: { kind: 'session_ready', sessionId } }
          : { kind: 'unresolved', code: 'workflow_startup_session_stop_unconfirmed' };
      }
      // Stop owns both physical termination and the confirmed-already-stopped
      // receipt. Never use the interrupted claim's observation signal here.
      const stopped = await requestSessionStop({ credentials: params.credentials, idOrPrefix: sessionId,
        expectedMachineId: startupIdentity.machineId, stopIntent: 'lifecycle_control',
        // The held Run proves this exact Session was started here. Preserve lifecycle intent at loopback.
        ...(heldRun ? { localOwningMachineStop: { machineId: params.machineId, stop: async (id: string) => {
          const result = await stopDaemonSession(id, { stopIntent: 'lifecycle_control' });
          return result.status === 'not_sent' ? { status: 'not_found' as const } : result;
        } } } : startupIdentity.recorded ? {
          invokeMachineRpc: call => callExactMachineRpc({ ...call, authorityCeiling: 'account_automation' }),
        } : {}) });
      if (!stopped.ok || stopped.sessionId !== sessionId || !isSessionStopConfirmed(stopped)) {
        return { kind: 'unresolved', code: 'workflow_startup_session_stop_unconfirmed' };
      }
      return { kind: 'cancelled', code: 'workflow_startup_session_stopped',
        execution: { kind: 'session_ready', sessionId } };
    };
    const missingStartup = { kind: 'unresolved', code: 'workflow_execution_correspondence_missing' } as const;
    const absentStartup = execution || input.terminalParent || input.cancellationRequested
      ? { kind: 'outcome_uncertain', code: 'workflow_startup_owner_absent' } as const : missingStartup;
    const recoverCommittedStartup = async (whenMissing: WorkflowInvocationRecoveryObservation): Promise<WorkflowInvocationRecoveryObservation> => {
      if (!startupIdentity || !input.index || !params.nativeActionOperations?.findSession) return missingStartup;
      let sessionId: string | null;
      try {
        sessionId = await params.nativeActionOperations.findSession(startupIdentity);
      } catch (error) {
        input.signal?.throwIfAborted();
        return { kind: 'unresolved', code: readActionErrorCodeV1(error) ?? 'workflow_startup_discovery_unavailable' };
      }
      if (!sessionId) return whenMissing;
      const learned = workflowStartupSessionExecution(startupIdentity.runId, input.index.id, sessionId);
      const stopping = (input.terminalParent || input.cancellationRequested) && !input.observationOnly;
      const observed = await observe({ ...input, ...(stopping ? { observationOnly: true } : {}),
        progress: { ...input.progress, execution: learned } });
      if (observed.kind === 'unresolved' && stopping) {
        const stopped = await stopCreatedSession(sessionId);
        return stopped.kind === 'cancelled' ? { ...stopped, kind: 'stopped', code: 'workflow_startup_session_stopped' }
          : { ...stopped, execution: learned };
      }
      return { ...observed, execution: observed.execution ?? learned };
    };
    if (!execution) {
      // Action leaves commit correspondence before dispatch. If that CAS
      // fails without storing it, the coordinator never releases the effect.
      // Retire only terminal custody; preserve the recorded uncertain outcome.
      if (input.terminalParent && input.progress.blockKind === 'action' && input.index?.lifecycle === 'outcome_uncertain') {
        return { kind: 'outcome_uncertain', code: 'workflow_execution_correspondence_missing' };
      }
      // An in-flight startup can fail before the Workflow observes its
      // accepted reply. An absent original owner closes observation only after
      // Session discovery; it proves neither cancellation nor lack of effects.
      if (input.progress.blockKind === 'step' && startupIdentity
        && (input.terminalParent || input.cancellationRequested || input.run?.state === 'interrupted'
          || input.observationOnly && startupIdentity.recorded)) {
        const { creationKey, machineId } = startupIdentity;
        let lookupFailure: string | null = null;
        const startup = await params.nativeActionOperations?.findStartup?.(startupIdentity).catch(error => {
          input.signal?.throwIfAborted();
          lookupFailure = readActionErrorCodeV1(error);
          return null;
        });
        if (startup?.kind === 'absent') return await recoverCommittedStartup(absentStartup);
        if (startup?.kind === 'found') {
          if (startup.target.machineId !== machineId) return missingStartup;
          try {
            readWorkflowActionOperationSnapshot({ kind: 'found', operation: startup.operation }, startup.target, {
              actionId: 'session.spawn_new', startupRequestId: creationKey, startupAccountId: accountId,
            });
          } catch { return missingStartup; }
          const learned = { kind: 'action' as const, actionId: 'session.spawn_new', actionRequestId: creationKey,
            localInputId: creationKey, input: { creationKey }, output: projectNativeJsonValueForTransport({ operation: startup.operation }),
            awaitedOperations: [startup.target] };
          const observed = await observe({ ...input, progress: { ...input.progress, execution: learned } });
          return { ...observed, execution: observed.execution ?? learned };
        }
        const unavailable = { kind: 'unresolved', code: lookupFailure ?? missingStartup.code } as const;
        if (startupIdentity.recorded) return await recoverCommittedStartup(unavailable);
        return unavailable;
      }
      return missingStartup;
    }
    if (execution.kind === 'session_ready') return { kind: 'completed', result: '' };
    if (execution.kind === 'action') {
      const observeDelivery = prepareWorkflowMessageDeliveryObservation({ ...params, execution, signal: input.signal });
      if (observeDelivery) {
        const cancel = !input.observationOnly && (input.terminalParent || input.cancellationRequested);
        const observed = await observeDelivery({ snapshotAtMs: now(), cancel });
        return observed.kind !== 'unresolved' || input.observationOnly || cancel ? observed : {
          ...observed, waitForCompletion: () => observeDelivery(),
        };
      }
      const id = ActionIdSchema.safeParse(execution.actionId);
      const isStartup = input.progress.blockKind === 'step' && execution.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
      const startupAddress = isStartup && execution.awaitedOperations?.find(operation => operation.key === 'startup');
      const startupSnapshot = startupAddress ? ActionOperationSnapshotV1Schema.safeParse(readRecord(execution.output).operation) : undefined;
      const startupOwner = startupAddress && startupIdentity?.recorded && accountId && startupSnapshot?.success
        && startupSnapshot.data.state === 'succeeded' && startupSnapshot.data.scope.accountId === accountId
        && startupSnapshot.data.requestId === startupIdentity.creationKey && execution.actionRequestId === startupIdentity.creationKey
        && startupAddress.machineId === startupIdentity.machineId ? { machineId: startupIdentity.machineId, accountId } : undefined;
      const startupApproval = startupOwner ? readWorkflowInvocationActionApprovalV1(execution) : null;
      const approvalExecution = startupApproval ? { ...execution, output: projectNativeJsonValueForTransport(startupApproval) } : execution;
      const approval = input.run ? await readWorkflowActionApprovalSettlement({ runId: input.run.id, execution: approvalExecution,
        ...(startupApproval && startupOwner ? { startupOwner } : {}), read: async artifactId => {
        const observed = await params.actionExecutor.execute('approval.request.get', { artifactId }, {
          surface: 'agent', authority: 'account_automation', executionRunTargetMachineId: params.machineId,
          ...(input.signal ? { signal: input.signal } : {}),
        });
        return observed.ok ? observed.result : null;
      } }) : ActionApprovalRequestCreatedResultSchema.safeParse(execution.output).success
        ? { kind: 'unresolved' as const, code: 'approval_unavailable' } : null;
      if (approval) {
        if (approval.kind === 'failed' && approval.code === 'approval_canceled'
          && (input.cancellationRequested || input.run?.state === 'cancelled')) {
          return { kind: 'cancelled', code: 'cancelled' };
        }
        if (approval.kind === 'unresolved' && approval.code === 'approval_required'
          && !input.observationOnly && params.observeApproval) {
          const receipt = ActionApprovalRequestCreatedResultSchema.parse(approvalExecution.output);
          const question = { artifactId: receipt.artifactId, actionRequestId: execution.actionRequestId, actionId: receipt.actionId,
            ...(startupApproval && startupOwner ? { machineId: startupOwner.machineId } : {}) };
          return { ...approval, waitForCompletion: async () => {
            // The Run was stopped while nobody here watched its question. Withdraw it now; an answer
            // that came first is observed below like any other.
            if (input.terminalParent || input.cancellationRequested) {
              await params.observeApproval!({ ...question, signal: AbortSignal.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON) });
            }
            await params.observeApproval!({ ...question, ...(input.signal ? { signal: input.signal } : {}) });
          } };
        }
        if (startupApproval && approval.kind === 'completed') {
          return await recoverCommittedStartup({ kind: 'unresolved', code: 'workflow_startup_session_unavailable' });
        }
        if (input.progress.blockKind === 'step' && (execution.actionId === 'discussion.invite' || execution.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) && approval.kind === 'completed') {
          // An allowed message still waits for its step to send it. A reserved slot is not a Session or a completed Workflow input.
          // Rejoin the original step's ordinary creation/admission owner.
          return input.terminalParent || input.cancellationRequested ? { kind: 'stopped', code: 'cancelled' }
            : { kind: 'unresolved', code: 'workflow_native_startup_ready' };
        }
        if (approval.kind === 'completed' && !approval.resultHeld) {
          if (isWorkflowExecutionRunStartAndWaitV1(execution.actionId, execution.input)) {
            const refusal = readWorkflowActionOutputRefusalV1(execution.actionId, approval.result, execution.input);
            if (refusal) {
              const { code, lifecycle, message, failureCause } = refusal;
              return { kind: lifecycle ?? 'failed', code, result: approval.result,
                ...(message === undefined ? {} : { message }), ...(failureCause === undefined ? {} : { failureCause }) };
            }
          }
          if (id.success && isIntentRunStartActionIdV1(id.data) && input.frozenActionContract?.completion) {
            const declaration = getActionSpec(id.data).completion;
            if (declaration?.awaits === 'execution_runs') {
              // An executed approval already dispatched these helpers. Observe the accepted Run IDs.
              const prepared = prepareActionCompletionV1(declaration, { ok: true, result: approval.result }, { input: execution.input });
              if (prepared.kind === 'awaiting') {
                const learned = { ...execution, ...prepared.state };
                const observed = await observe({ ...input, progress: { ...input.progress, execution: learned } });
                return { ...observed, execution: observed.execution ?? learned };
              }
              if (prepared.kind === 'failed' && 'noRunsLaunched' in prepared) {
                return { kind: 'failed', code: prepared.errorCode,
                  ...(prepared.value === undefined ? {} : { result: prepared.value }),
                  ...(prepared.error === undefined ? {} : { message: prepared.error }),
                  ...(prepared.failureCause === undefined ? {} : { failureCause: prepared.failureCause }) };
              }
              return { kind: 'outcome_uncertain', code: 'outcome_uncertain' };
            }
          }
        }
        return approval;
      }
      // Native work can start before returning an acceptance/output envelope.
      // The durable Action request identity still names that original owner;
      // losing its observer never authorizes replay or unsolicited cancellation.
      if (input.progress.blockKind === 'action' && id.success && getActionSpec(id.data).operation
        && resolveActionExecutionPlacementForInput(getActionSpec(id.data), execution.input, { kind: 'workflowRun' }, 'agent') === 'machine' && !execution.awaitedOperations?.length
        && !execution.awaitedRuns?.length && !execution.awaitedWorkflows?.length && execution.output === undefined && params.nativeActionOperations?.findAction) {
        try {
          const found = await params.nativeActionOperations.findAction(execution, { readClaimMachineId: input.readClaimMachineId, signal: input.signal });
          // Positive absence retires observation custody, never proves what
          // historical effects occurred or authorizes replaying the Action.
          if (found?.kind === 'absent') return { kind: 'outcome_uncertain', code: LOST_ACTION_OPERATION_CODE };
          if (found?.kind === 'found' && found.operation.actionId === execution.actionId
            && found.operation.requestId === execution.actionRequestId
            && found.operation.scope.machineId === found.target.machineId
            && found.operation.operationId === found.target.operationId) {
            const learned = { ...execution, awaitedOperations: [found.target] };
            const observed = await observe({ ...input, progress: { ...input.progress, execution: learned } });
            return { ...observed, execution: observed.execution ?? learned };
          }
        } catch { input.signal?.throwIfAborted(); }
        // No exact receipt is not proof that an admitted effect stopped.
        return { kind: 'unresolved', code: 'action_operation_observation_unavailable' };
      }
      if (execution.awaitedOperations?.length) {
        if (!id.success) {
          return { kind: 'outcome_uncertain', code: 'outcome_uncertain' };
        }
        const transport = params.nativeActionOperations;
        if (!transport) return { kind: 'unresolved', code: 'action_operation_observation_unavailable' };
        if (isStartup && startupIdentity && (execution.actionRequestId !== startupIdentity.creationKey
          || execution.awaitedOperations.some(target => target.machineId !== startupIdentity.machineId))) {
          return { kind: 'unresolved', code: 'action_operation_correspondence_mismatch' };
        }
        try {
          const read = (raw: unknown, target: ActionCompletionOperation) => readWorkflowActionOperationSnapshot(raw, target,
            { actionId: execution.actionId, ...(isStartup ? { startupRequestId: execution.actionRequestId, startupAccountId: accountId } : {}) });
          const snapshots = await Promise.all(execution.awaitedOperations.map(async (target) => ({ target,
            raw: await transport.get(target, input.signal) }))).catch(error => {
            if (!isStartup || !startupIdentity?.recorded || execution.awaitedOperations?.length !== 1) throw error;
            input.signal?.throwIfAborted();
            return { kind: 'unresolved', code: readActionErrorCodeV1(error) ?? 'action_operation_observation_unavailable' } as const;
          });
          if (!Array.isArray(snapshots)) return await recoverCommittedStartup(snapshots);
          // Persisted startup correspondence can outlive the process-local
          // operation just as the pre-response row can. Only its recorded
          // Machine can establish absence.
          if (isStartup && startupIdentity && snapshots.length === 1
            && ActionOperationGetV1ResponseSchema.parse(snapshots[0]!.raw).kind === 'not_found') {
            const output = execution.output;
            const failed = readRetainedWorkflowSessionStartupFailure(output && typeof output === 'object' && !Array.isArray(output) && 'operation' in output
              ? output.operation : undefined, snapshots[0]!.target, execution.actionRequestId, accountId);
            if (failed) return failedOperationObservation(failed, true);
            return await recoverCommittedStartup(absentStartup);
          }
          const observedOperations = snapshots.flatMap(({ target, raw }) => {
            const operation = read(raw, target);
            return operation ? [{ target, operation }] : [];
          });
          const deferredStartup = isStartup && observedOperations.length === 1 ? observedOperations[0]?.operation : undefined;
          if (deferredStartup && readDeferredWorkflowSessionStartupApprovalV1(deferredStartup)) {
            if (!startupIdentity?.recorded || !accountId || !startupAddress || startupAddress.operationId !== deferredStartup.operationId) {
              return { kind: 'unresolved', code: 'action_operation_correspondence_mismatch' };
            }
            const learned = { ...execution, output: projectNativeJsonValueForTransport({ operation: deferredStartup }) };
            const observed = await observe({ ...input, progress: { ...input.progress, execution: learned } });
            return { ...observed, execution: observed.execution ?? learned };
          }
          const uncertain = observedOperations.find(({ operation }) => operation.observation?.kind === 'outcome_uncertain');
          if (uncertain) return { kind: 'outcome_uncertain', code: uncertain.operation.observation!.code };
          if (!input.terminalParent && !input.cancellationRequested) {
            for (const { operation } of observedOperations) {
              const consent = readProjectSetupConsentHoldV1(execution.actionId, { operation });
              if (consent) return { kind: 'unresolved', code: consent.code, setupConsentOutput: { operation } };
            }
          }
          const pending = observedOperations.filter(({ operation }) => (operation.state === 'accepted' || operation.state === 'running')
            && (!operation.setupReview || input.terminalParent || input.cancellationRequested));
          if (pending.length) {
            if (!input.observationOnly && (input.terminalParent || input.cancellationRequested)) {
              // A requested/refused/lost stop is never terminal process evidence.
              await Promise.allSettled(pending.map(({ target }) => transport.cancel(target, input.signal)));
            }
            return { kind: 'unresolved', code: 'action_operation_pending', ...(!input.observationOnly ? {
              waitForCompletion: async () => {
                await Promise.all(pending.map(async ({ target }) => {
                  const operation = read(await transport.wait(target, input.signal), target);
                  if (operation && (operation.state === 'accepted' || operation.state === 'running')) throw new Error('action_operation_pending');
                }));
              },
            } : {}) };
          }
          // Missing historical output cannot retire a still-live sibling. The
          // existing pending wait above drains its custody before recording loss.
          if (observedOperations.length !== snapshots.length) return { kind: 'outcome_uncertain', code: LOST_ACTION_OPERATION_CODE };
          if (execution.output === undefined) {
            const failed = observedOperations.find(({ operation }) => operation.state === 'failed');
            if (failed) return failedOperationObservation(failed.operation,
              input.progress.blockKind === 'step' && execution.actionId === 'session.spawn_new');
            if (observedOperations.some(({ operation }) => operation.state === 'cancelled')) return { kind: 'cancelled', code: 'cancelled' };
            // A projected native receipt proves settlement, but cannot recreate
            // a lost Action result/acceptance envelope for completion adapters.
            return { kind: 'outcome_uncertain', code: 'outcome_uncertain' };
          }
          // A step's cold-start operation owns startup, not its input result.
          // Open control still needs the retained executor's exact input;
          // closed control must first handle any Session created by startup.
          if (input.progress.blockKind === 'step') {
            const failed = observedOperations.find(({ operation }) => operation.state === 'failed');
            if (failed) return failedOperationObservation(failed.operation, execution.actionId === 'session.spawn_new');
            if (observedOperations.some(({ operation }) => operation.state === 'cancelled')) return { kind: 'cancelled', code: 'cancelled' };
            if (isStartup && startupIdentity && input.index && observedOperations.length === 1) {
              const { operation } = observedOperations[0]!;
              const result = operation.result;
              if (operation.requestId !== execution.actionRequestId || !result || typeof result !== 'object'
                || Array.isArray(result) || !('sessionId' in result) || typeof result.sessionId !== 'string' || !result.sessionId) {
                throw new Error('action_operation_correspondence_mismatch');
              }
              const stopping = !input.observationOnly && (input.terminalParent || input.cancellationRequested);
              // Stop proves an encrypted guest's step Session by its id alone, also when its process left no record here.
              if (stopping && params.credentials.heldWorkflowRun) return await stopCreatedSession(result.sessionId);
              const authorized = await resolveWorkflowAuthorizedSession({ credentials: params.credentials,
                sessionId: result.sessionId, machineId: startupIdentity.machineId, creationKey: startupIdentity.creationKey,
                sessionCreationTag: deriveWorkflowSessionCreationTag(startupIdentity.serverIdentityId ?? observedOperations[0]!.target.serverId,
                  startupIdentity.runId, startupIdentity.creationKey),
                ...(input.signal ? { signal: input.signal } : {}) });
              if (!authorized) return { kind: 'unresolved', code: 'workflow_startup_session_unavailable' };
              if (!stopping) {
                // A lost admission acknowledgement can leave startup correspondence
                // even though the exact Workflow input reached this Session. Startup
                // success alone is never its result: reuse the exact input observer.
                const learned = workflowStartupSessionExecution(startupIdentity.runId, input.index.id, result.sessionId);
                const observed = await observe({ ...input, progress: { ...input.progress, execution: learned } });
                return { ...observed, execution: observed.execution ?? learned };
              }
              // Startup may outlive Cancel without admitting the Workflow input.
              // Stop the exact newly-created Session through its physical-stop
              // owner; a requested or unconfirmed stop does not settle custody.
              return await stopCreatedSession(result.sessionId);
            }
            return { kind: 'unresolved', code: 'workflow_native_startup_ready' };
          }
          if (!input.frozenActionContract?.completion) return { kind: 'outcome_uncertain', code: 'outcome_uncertain' };
          const completion = await resumeActionCompletionV1({ actionId: execution.actionId,
            completion: input.frozenActionContract.completion,
            context: { input: execution.input },
            state: { output: execution.output, awaitedOperations: execution.awaitedOperations },
            resolveDeclaration: () => getActionSpec(id.data).completion,
            observeOperation: async (target) => observedOperations.find((entry) => entry.target.key === target.key
              && entry.target.operationId === target.operationId && entry.target.serverId === target.serverId
              && entry.target.machineId === target.machineId)?.operation,
          });
          if (completion.kind === 'failed') {
            const consent = readProjectSetupConsentHoldV1(execution.actionId, completion.value);
            const output = ProjectCommandActionOutputV1Schema.safeParse(completion.value);
            if (consent && output.success) return { kind: 'unresolved', code: consent.code, setupConsentOutput: output.data };
            return { kind: 'failed', code: completion.errorCode,
              ...(completion.value === undefined ? {} : { result: completion.value }),
              ...(completion.error === undefined ? {} : { message: completion.error }),
              ...(completion.failureCause ? { failureCause: completion.failureCause } : {}) };
          }
          return completion.kind === 'completed' ? { kind: 'completed', result: completion.value }
            : { kind: completion.kind === 'observation_pending' ? 'needs_attention' : completion.kind, code: completion.errorCode };
        } catch (error) {
          input.signal?.throwIfAborted();
          return { kind: 'unresolved',
            code: (isStartup ? readActionErrorCodeV1(error) : null) ?? 'action_operation_observation_unavailable' };
        }
      }
      if (execution.awaitedWorkflows?.length) {
        if (!id.success || execution.output === undefined || !input.frozenActionContract?.completion) {
          return { kind: 'outcome_uncertain', code: 'outcome_uncertain' };
        }
        const transport = params.nativeActionWorkflows;
        if (!transport) return { kind: 'unresolved', code: 'target_unavailable' };
        try {
          const snapshots = await Promise.all(execution.awaitedWorkflows.map(async target => {
            const native = WorkflowRunGetResultV1Schema.parse(await transport.get(target.runId, input.signal));
            if (native.run.id !== target.runId) throw new Error('workflow_correspondence_mismatch');
            return { ...target, native };
          }));
          const active = snapshots.filter(({ native }) => !isTerminalAutomationRunStateV3(native.run.state));
          if (active.length) {
            if (!input.observationOnly && (input.terminalParent || input.cancellationRequested)) {
              await Promise.allSettled(active.map(({ runId, native }) => transport.cancel(runId, native.run.revision, input.signal)));
            }
            return { kind: 'unresolved', code: 'workflow_outcome_unresolved', ...(!input.observationOnly ? { waitForCompletion: async () => {
              // The native wait wakes reconciliation; only the completion owner settles it.
              await Promise.all(active.map(target => transport.wait(target.runId, input.signal)));
            } } : {}) };
          }
          const completion = await resumeActionCompletionV1({ actionId: execution.actionId, completion: input.frozenActionContract.completion,
            context: { input: execution.input }, state: { output: execution.output, awaitedWorkflows: execution.awaitedWorkflows },
            resolveDeclaration: () => getActionSpec(id.data).completion, observeWorkflow: async target => {
              const observed = snapshots.find(snapshot => snapshot.key === target.key && snapshot.runId === target.runId);
              if (!observed) throw new Error('workflow_correspondence_mismatch');
              return { observation: 'terminal', matchedCondition: 'terminal',
                run: await withEndedWorkflowRunUsage(observed.native.run, () => transport.get(target.runId, input.signal, true)),
                ...(observed.native.result === undefined ? {} : { result: observed.native.result }) };
            } });
          const usage = completion.usage ? { usage: completion.usage } : {};
          return completion.kind === 'completed' ? { kind: 'completed', result: completion.value, ...usage }
            : { kind: completion.kind === 'observation_pending' ? 'needs_attention' : completion.kind, code: completion.errorCode, ...usage };
        } catch (error) { input.signal?.throwIfAborted(); return { kind: 'unresolved', code: readActionErrorCodeV1(error) ?? 'action_failed' }; }
      }
      // The stopped Run closes its own Review round, so nothing about this step stays unknown.
      if (execution.actionId === REVIEW_SETTLE_ROUND_ACTION_ID_V1 && execution.output === undefined
        && (input.cancellationRequested || input.run?.state === 'cancelled')) return { kind: 'cancelled', code: 'cancelled' };
      if (!id.success || !execution.awaitedRuns?.length || execution.output === undefined || !input.frozenActionContract?.completion) {
        return { kind: 'outcome_uncertain', code: 'outcome_uncertain' };
      }
      if (!params.nativeActionRuns) return { kind: 'unresolved', code: 'execution_run_observation_unavailable' };
      try {
        const snapshots = await Promise.all(execution.awaitedRuns.map(async (run) => {
          try {
            const read = await params.nativeActionRuns!.get(run.runId, input.signal, run.sessionId);
            const refusal = parseActionExecuteFailure(read);
            const parsed = ExecutionRunGetResponseAnswerSchema.safeParse(read);
            if (parsed.success && parsed.data.run.runId === run.runId) {
              const outcome = readActionCompletionRunObservationV1(parsed.data, run.observation);
              return { ...run, end: undefined, outcome, active: parsed.data.run.status === 'running'
                && (!run.observation || isActionCompletionRunObservationPendingV1(outcome)) };
            }
            const end = await readForgottenRunEnd(run.runId, refusal?.errorCode, input,
              { machineId: params.machineId, startedOnMachineId: input.progress.workspace?.descriptor?.machineId });
            const kind = refusal?.errorCode === 'execution_run_not_found' ? 'outcome_uncertain' : 'observation_pending';
            return { ...run, end, outcome: { kind,
              code: refusal?.errorCode ?? 'execution_run_correspondence_mismatch' }, active: false } as const;
          } catch (error) {
            input.signal?.throwIfAborted();
            return { ...run, end: undefined, outcome: { kind: 'observation_pending' as const,
              code: readActionErrorCodeV1(error) ?? 'execution_run_observation_unavailable' }, active: false };
          }
        }));
        const active = snapshots.filter(snapshot => snapshot.active);
        if (active.length) {
          let stopUnavailable = false;
          if (!input.observationOnly && (input.terminalParent || input.cancellationRequested)) {
            const stopped = await Promise.allSettled(active.map(async ({ runId, sessionId }) => await params.nativeActionRuns!.stop(runId, input.signal, sessionId)));
            stopUnavailable = stopped.some((result) => result.status === 'rejected');
          }
          // Stop acceptance is not terminal proof. The indexed recovery owner
          // retains this exact native wait even if the Stop response was lost.
          return { kind: 'unresolved', code: stopUnavailable ? 'execution_run_observation_unavailable' : 'execution_run_input_pending',
            ...(!input.observationOnly ? { waitForCompletion: async () => {
              const waited = await Promise.allSettled(active.map(async ({ runId, sessionId, observation }) => {
                const parsed = ExecutionRunGetResponseAnswerSchema.safeParse(await params.nativeActionRuns!.wait(runId, input.signal, observation, sessionId));
                if (!parsed.success || parsed.data.run.runId !== runId
                  || isActionCompletionRunObservationPendingV1(readActionCompletionRunObservationV1(parsed.data, observation))) {
                  throw new Error('execution_run_terminal_observation_unavailable');
                }
              }));
              for (const result of waited) if (result.status === 'rejected') throw result.reason;
            } } : {}),
          };
        }
        const snapshotsByKey = new Map(snapshots.map(snapshot => [snapshot.key, snapshot]));
        const completion = await resumeActionCompletionV1({ actionId: execution.actionId, completion: input.frozenActionContract.completion,
          context: { input: execution.input },
          state: { output: execution.output, awaitedRuns: execution.awaitedRuns },
          resolveDeclaration: () => getActionSpec(id.data).completion,
          observeRun: async (run) => {
            const snapshot = snapshotsByKey.get(run.key);
            return snapshot?.runId === run.runId ? snapshot.outcome
              : { kind: 'observation_pending', code: 'execution_run_correspondence_mismatch' };
          } });
        const forgotten = snapshots[0]?.end;
        if (forgotten && completion.observationOutput === undefined && snapshots.every(snapshot => snapshot.end)) return forgotten;
        const usage = completion.usage ? { usage: completion.usage } : {};
        const observedExecution = completion.observationOutput === undefined ? {}
          : { execution: { ...execution, output: completion.observationOutput } };
        if (completion.kind === 'observation_pending') {
          return { kind: 'needs_attention', code: completion.errorCode, ...observedExecution };
        }
        if (completion.kind === 'completed') {
          const refusal = readWorkflowActionOutputRefusalV1(execution.actionId, completion.value, execution.input);
          if (refusal) {
            const { lifecycle, code, message, failureCause } = refusal;
            const reason = { code, ...(failureCause ? { failureCause } : {}), ...usage, ...observedExecution };
            if (lifecycle === 'outcome_uncertain') return { kind: lifecycle, ...reason };
            return { kind: lifecycle ?? 'failed', ...reason, ...(message === undefined ? {} : { message }), result: completion.value };
          }
        }
        return completion.kind === 'completed' ? { kind: 'completed', result: completion.value, ...usage, ...observedExecution }
          : { kind: completion.kind, code: completion.errorCode, ...usage, ...observedExecution,
            ...(completion.value === undefined ? {} : { result: completion.value }),
            ...(completion.kind === 'failed' && completion.error !== undefined ? { message: completion.error } : {}),
            ...(completion.kind === 'failed' && completion.failureCause !== undefined ? { failureCause: completion.failureCause } : {}) };
      } catch (error) {
        input.signal?.throwIfAborted();
        return { kind: 'unresolved', code: readActionErrorCodeV1(error) ?? 'execution_run_observation_unavailable' };
      }
    }
    if (execution.kind === 'session') {
      const sessionId = execution.sessionId;
      const stopping = !input.observationOnly && (input.terminalParent || input.cancellationRequested);
      type SessionInputProgress = Parameters<NonNullable<Extract<WorkflowInvocationRecoveryObservation,
        { kind: 'unresolved' }>['waitForCompletion']>>[0];
      const withWorkingDeadline = async <Result>(operate: (clock: WorkflowObservationClock) => Promise<Result>) => {
        const clock = createWorkflowObservationClock(input.progress.observationDeadline);
        try {
          return await operate(clock);
        } finally {
          clock.dispose();
        }
      };
      const readContinuation = input.observationOnly ? undefined : params.readInputContinuation;
      const stopTarget = createWorkflowSessionInputStopTargetResolver({ credentials: params.credentials,
        machineId: input.progress.workspace?.descriptor?.machineId });
      const readExact = (localId: string, options: Pick<Parameters<typeof observeSession>[0],
        'snapshotAtMs' | 'workingDeadline' | 'observeThroughHomeReplyWait' | 'observeReply' | 'onInputMaterialized' | 'onAttentionRequired'>) =>
        observeSession({ credentials: params.credentials, sessionId, localId, ...options,
          ...(readContinuation ? { onResolvedSessionTarget: stopTarget.remember } : {}),
          ...(input.signal ? { signal: input.signal } : {}) });
      const observeReply = (localId: string, sessionInput: SessionInputProgress, workingDeadline: WorkflowObservationClock) =>
        readExact(localId, {
          workingDeadline,
          onInputMaterialized: async acceptedAtMs => {
            const expiresAt = await sessionInput?.onInputMaterialized?.(acceptedAtMs);
            if (expiresAt !== undefined) workingDeadline.arm(expiresAt);
          },
          onAttentionRequired: async attention => {
            const deadline = workingDeadline.observeAttention(attention !== null);
            if (deadline) await sessionInput?.onWorkingDeadline?.(deadline);
          },
        });
      const stopSessionInput = async (localId: string, failureIssue?: SessionRuntimeIssueV1) => {
        const target = await stopTarget.resolve(sessionId, failureIssue);
        return target ? await cancelSession({
          credentials: params.credentials,
          sessionId,
          localId,
          ...target,
          ...(failureIssue !== undefined ? { failureIssue } : {}),
        }) : null;
      };
      const follow = (localId: string, initial: WorkflowSessionInputObservation,
        readContinuation: ReadWorkflowSessionInputContinuation,
        sessionInput: SessionInputProgress, clock: WorkflowObservationClock): Promise<WorkflowInvocationRecoveryObservation> =>
        followWorkflowSessionInputContinuation<WorkflowInvocationRecoveryObservation>({
          sessionId, localId, initial,
          readContinuation: request => readContinuation(request, stopTarget.readOwner(request.sessionId)),
          signal: input.signal, readDeadlineMs: clock.readExpiresAt,
          stopping, onWaiting: sessionInput?.onQuotaWait,
          observe: nextLocalId => stopping ? readExact(nextLocalId, { snapshotAtMs: now() }) : observeReply(nextLocalId, sessionInput, clock),
          settle: async (currentLocalId, result) => {
            const current = await settleCurrent(currentLocalId, result, true);
            return current.kind === 'unresolved' && current.waitForCompletion
              ? await current.waitForCompletion(sessionInput) ?? current : current;
          },
          shouldStopOnAbort: () => stopsWorkflowOwnedWork(input.signal),
          stopInput: async (stoppedLocalId, failureIssue) => {
            const stopped = await stopSessionInput(stoppedLocalId, failureIssue);
            if (!stopped) return projectWorkflowSessionInputStopFailure({ code: 'workflow_conversation_unavailable' });
            if (stopped.kind === 'turn_cancel_unavailable'
              || stopped.kind === 'turn_cancel_refused' && !(failureIssue && stopped.status === 'notCurrent')) {
              return projectWorkflowSessionInputStopFailure(stopped);
            }
            return undefined;
          },
          abort: async (runningLocalId, stopFailure) => {
            if (runningLocalId && (stopping || stopsWorkflowOwnedWork(input.signal))) {
              return await settleCurrent(runningLocalId, { kind: 'pending' }, true, true);
            }
            if (stopFailure) return { kind: 'unresolved', code: stopFailure.errorCode };
            return stopping ? { kind: 'cancelled', code: 'session_input_cancelled' }
              : { kind: 'unresolved', code: 'session_input_pending' };
          },
          ended: (code, message) => ({ kind: 'failed', code, ...(message !== undefined ? { message } : {}) }),
          unavailable: code => ({ kind: 'unresolved', code }),
        });
      const finish = async (localId: string, result: WorkflowInvocationRecoveryObservation): Promise<WorkflowInvocationRecoveryObservation> => {
        if (!input.observationOnly && input.run && input.index
          && (result.kind === 'failed' || result.kind === 'cancelled' || result.kind === 'needs_attention')
          && localId === deriveWorkflowSessionInputLocalIdV2({
            purpose: 'invocation', runId: input.run.id, invocationRecordId: input.index.id,
          })) {
          await retireWorkflowSessionInput({ credentials: params.credentials, sessionId, localId, readPending: true });
        }
        return result;
      };
      const settleCurrent = async (localId: string, result: WorkflowSessionInputObservation,
        carryObservation = false, stopRequested = stopping): Promise<WorkflowInvocationRecoveryObservation> => {
        let homeOrigin = false;
        const completion: Pick<Extract<WorkflowInvocationRecoveryObservation, { kind: 'unresolved' }>, 'waitForCompletion'> = input.observationOnly ? {} : {
          // A Stop acknowledgement is followed by exact terminal evidence.
          waitForCompletion: sessionInput => withWorkingDeadline(async clock => {
            const settled = homeOrigin ? await readExact(localId, { observeThroughHomeReplyWait: true })
              : stopping ? await readExact(localId, input.run?.state === 'cancelled' ? { observeReply: false } : {})
              : await observeReply(localId, sessionInput, clock);
            if (!stopping && !homeOrigin && !settled.ok && settled.code === 'session_reply_timeout') {
              return finish(localId, { kind: 'failed', code: 'workflow_step_timeout' });
            }
            if (!settled.ok || settled.sessionId !== sessionId || settled.localId !== localId) {
              throw new Error('session_input_terminal_observation_unavailable');
            }
            const result = classifyWorkflowSessionInputResult(settled.result, settled.replyOutcome);
            if (result.kind === 'pending') {
              if (!stopping && !homeOrigin && clock.expired()) {
                return finish(localId, { kind: 'failed', code: 'workflow_step_timeout' });
              }
              throw new Error('session_input_terminal_observation_unavailable');
            }
            if (readContinuation && !homeOrigin && isWorkflowSessionInputUsageLimit(result)) {
              return await follow(localId, result, readContinuation, sessionInput, clock);
            }
            // Home reports publisher loss only to the live waiter. A snapshot cannot recover it.
            return carryObservation || (result.kind === 'cancelled' && result.code === WORKFLOW_STEP_STOPPED_BY_PERSON)
              || (result.kind === 'failed' && result.code === SESSION_HOST_LOST_TURN_ISSUE_CODE)
              ? await settleCurrent(localId, result) : undefined;
          }),
        };
        if (result.kind === 'pending' && input.run?.state === 'cancelled' && !input.observationOnly) {
          // Original reply custody may be unknown after a Discussion participant
          // is archived. Read physical custody through the same exact-input owner;
          // this cannot settle publication or substitute an unbound final answer.
          try {
            const physical = await readExact(localId, { observeReply: false, snapshotAtMs: now() });
            if (physical.ok && physical.sessionId === execution.sessionId && physical.localId === localId) {
              const custody = classifyWorkflowSessionInputResult(physical.result, physical.replyOutcome);
              if (custody.kind === 'needs_attention') return { ...custody, kind: 'stopped' };
            }
          } catch {
            input.signal?.throwIfAborted();
          }
        }
        switch (result.kind) {
          case 'completed': return localId === execution.localInputId ? result : { ...result, observedSessionInputLocalId: localId };
          case 'failed': return finish(localId, localId === execution.localInputId ? result : { ...result, observedSessionInputLocalId: localId });
          case 'needs_attention':
            // The exact input is terminal even when no result can be recovered.
            // Cancel ends that result obligation; preserve its missing-result
            // evidence while retiring physical custody through the stopped arm.
            await finish(localId, result);
            return input.run?.state === 'cancelled' && !input.observationOnly
              ? { ...result, kind: 'stopped' } : result;
          case 'pending':
            if (!stopRequested) {
              return { kind: 'unresolved', code: 'session_input_pending', ...completion };
            }
            break;
          case 'cancelled': return finish(localId, { ...result, code: stopRequested ? 'session_input_cancelled' : result.code ?? 'session_input_cancelled' });
        }
        let cancelled: Awaited<ReturnType<typeof cancelSession>>;
        try {
          if (localId === execution.localInputId && params.homeOrigin && input.run && input.index?.lifecycle === 'cancel_requested') {
            const stop = await params.homeOrigin(input.run.id, { cancel: {
              sessionId: execution.sessionId, invocationRecordId: input.index.id,
            } }, input.signal);
            if (stop.kind !== 'machine') {
              homeOrigin = stop.kind === 'cancel' && stop.sessionId === execution.sessionId;
              if (homeOrigin && stop.kind === 'cancel' && stop.result === 'withdrawn') {
                return { kind: 'cancelled', code: 'workflow_origin_input_withdrawn' };
              }
              return { kind: 'unresolved', code: 'workflow_origin_input_stop_pending', ...completion };
            }
          }
          const stop = await stopSessionInput(localId);
          if (!stop) return { kind: 'unresolved', code: 'workflow_conversation_unavailable', ...completion };
          cancelled = stop;
        } catch {
          return { kind: 'unresolved', code: 'session_input_cancel_unavailable', ...completion };
        }
        const outcome = classifyWorkflowInputCancellation(cancelled);
        return outcome.kind === 'unresolved' ? { ...outcome, ...completion } : outcome;
      };
      let observed: Awaited<ReturnType<typeof observeSession>>;
      try {
        observed = await readExact(execution.localInputId, { snapshotAtMs: now() });
      } catch {
        return { kind: 'unresolved', code: 'session_input_result_read_failed' };
      }
      if (!observed.ok) return { kind: 'unresolved', code: observed.code };
      const result = classifyWorkflowSessionInputResult(observed.result, observed.replyOutcome);
      if (readContinuation && isWorkflowSessionInputUsageLimit(result)) {
        if (stopping) return await withWorkingDeadline(clock => follow(execution.localInputId, result, readContinuation, undefined, clock));
        // A provider decision or continued input can outlive this indexed pass.
        return { kind: 'unresolved', code: 'session_input_pending',
          waitForCompletion: sessionInput => withWorkingDeadline(clock => follow(execution.localInputId, result, readContinuation, sessionInput, clock)) };
      }
      return await settleCurrent(execution.localInputId, result);
    }

    return await observeWorkflowDetachedRunRecovery(params, { ...input, execution,
      startedOnMachineId: input.progress.workspace?.descriptor?.machineId,
      workflowRunId: input.run?.id,
      observationDeadline: input.progress.observationDeadline,
    });
  };
}
