import { POOL_WITHOUT_ACCOUNT } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { ActionOperationSnapshotV1Schema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { MachinePoolCapacityWaitV1 } from '@happier-dev/protocol/machines/pools/v1';
import { WORKFLOW_STEP_STOPPED_WITH_DAEMON, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { ActionCompletionOperation } from '@happier-dev/protocol/actions/actionCompletion';
import { readActionFailurePresentationV1 } from '@happier-dev/protocol/actions/actionFailurePresentation';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SPAWN_SESSION_ERROR_CODES, SessionLaunchRetiredV1Schema, normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import { isDefiniteSpawnPreAdmissionRejection } from '@/session/services/spawnPreAdmissionRejection';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { WorkflowSessionCompositionError } from './workflowConversation';
import { SessionSpawnNewActionResultV1Schema, type SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionLifecycleStateReason } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectSessionRuntimeIssueMetadataV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { WINDOWS_TERMINAL_ACCESS_FAILURE } from '@/daemon/platform/windows/windowsTerminalSpawn';

export class WorkflowSessionTargetUnavailable extends WorkflowSessionCompositionError {
  constructor(readonly machineId: string, code: 'daemon_shutting_down' | 'machine_offline') {
    super(code);
  }
}

/** Only an exact target refusal with affirmative no-effect evidence can move a start. */
export function readWorkflowSessionTargetUnavailable(
  machineId: string, code: string, effectAttempted: boolean | undefined,
): WorkflowSessionTargetUnavailable | undefined {
  return effectAttempted === false && (code === 'daemon_shutting_down' || code === 'machine_offline')
    ? new WorkflowSessionTargetUnavailable(machineId, code) : undefined;
}

export class WorkflowSessionCapacityRefusal extends WorkflowSessionCompositionError {
  constructor(readonly wait: MachinePoolCapacityWaitV1) {
    super('waiting_for_capacity');
  }
}

/** Replay only a startup the creator refused before attempting the effect. */
export async function retryWorkflowSessionStartupForCapacity<T>(
  start: (retry: boolean) => Promise<T>,
  wait?: (details: MachinePoolCapacityWaitV1) => Promise<void>,
): Promise<T> {
  let retry = false;
  for (;;) {
    try {
      return await start(retry);
    } catch (error) {
      if (!(error instanceof WorkflowSessionCapacityRefusal) || !wait) throw error;
      await wait(error.wait);
      retry = true;
    }
  }
}

/** Retain the creator's existing typed projection, including its retry decision. */
export function readWorkflowSessionStartupRefusal(error: unknown): Extract<SessionSpawnNewResultV1, { type: 'error' }> | undefined {
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string'
    || !('details' in error) || !error.details || typeof error.details !== 'object') return undefined;
  const details = error.details;
  const response = 'spawnResponse' in details ? details.spawnResponse : undefined;
  const errorDetail = 'errorDetail' in details ? details.errorDetail
    : response && typeof response === 'object' && 'errorDetail' in response ? response.errorDetail : undefined;
  const detail = normalizeSpawnSessionErrorDetail(errorDetail);
  // An unclassified failure does not prove launch retirement. Its original
  // internal error, including nonce/transport uncertainty, must remain intact.
  if (!detail || detail.kind === 'launch_retired') return undefined;
  const originalCode = response && typeof response === 'object' && 'errorCode' in response
    && typeof response.errorCode === 'string' ? response.errorCode : error.code;
  const source = response && typeof response === 'object' ? response : details;
  return projectSessionSpawnFailure({ errorCode: originalCode, errorMessage: error.message, errorDetail: detail,
    ...('agentId' in details ? { agentId: details.agentId } : {}),
    ...('effectAttempted' in source ? { effectAttempted: source.effectAttempted } : {}),
    ...('sessionId' in source ? { sessionId: source.sessionId } : {}) });
}

export function readWorkflowSessionPlacementRefusal(
  refusal: Extract<SessionSpawnNewResultV1, { type: 'error' }>, machineId?: string,
): WorkflowSessionCapacityRefusal | WorkflowSessionTargetUnavailable | undefined {
  if (refusal.code === 'waiting_for_capacity') return new WorkflowSessionCapacityRefusal(refusal.details);
  if (!machineId || ('sessionId' in refusal && refusal.sessionId)) return undefined;
  const launchCode = 'launchError' in refusal ? refusal.launchError?.code : undefined;
  return readWorkflowSessionTargetUnavailable(machineId, launchCode ?? refusal.code,
    'effectAttempted' in refusal ? refusal.effectAttempted : undefined);
}

export function readWorkflowCommittedStartupShutdown(
  refusal: Extract<SessionSpawnNewResultV1, { type: 'error' }>,
): WorkflowSessionCompositionError | undefined {
  return 'sessionId' in refusal && refusal.sessionId
    && 'launchError' in refusal && refusal.launchError?.code === 'daemon_shutting_down'
    ? new WorkflowSessionCompositionError(WORKFLOW_STEP_STOPPED_WITH_DAEMON) : undefined;
}

/** Decode the creator’s refusal for both live and recovered Workflow steps. */
function workflowSessionStartupRefusalError(
  refusal: Extract<SessionSpawnNewResultV1, { type: 'error' }>, occurredAt: number, machineId?: string,
): WorkflowSessionCompositionError {
  const shutdown = readWorkflowCommittedStartupShutdown(refusal);
  if (shutdown) return shutdown;
  const placementRefusal = readWorkflowSessionPlacementRefusal(refusal, machineId);
  if (placementRefusal) return placementRefusal;
  const launch = 'launchError' in refusal ? refusal.launchError : undefined;
  const provider = 'providerError' in refusal ? refusal.providerError : undefined;
  const code = launch?.code ?? provider?.code ?? refusal.code;
  const providerCause = provider ? readSessionRuntimeFailureCause(provider, 'client_start') : undefined;
  // Target placement supplies a redacted, user-facing explanation for this refusal.
  const targetCliRefusal = launch?.code === 'agent_cli_target_unavailable'
    && launch.failureCause?.actionCause?.phase === 'session.target.prepare' ? launch : undefined;
  if (targetCliRefusal) {
    return new WorkflowSessionCompositionError(code, targetCliRefusal.message, undefined, undefined, undefined,
      targetCliRefusal.failureCause?.actionCause);
  }
  const actionFailureCause = ('failureCause' in refusal ? refusal.failureCause : undefined) ?? providerCause?.actionCause;
  // The Home no longer shows this computer to the person who started the Run.
  if (actionFailureCause?.phase === 'rpc.admission.machine' && actionFailureCause.errorCode === 'access_denied') {
    const withdrawn = 'machine_access_withdrawn' satisfies SessionLifecycleStateReason;
    return new WorkflowSessionCompositionError(withdrawn, withdrawn, undefined, undefined, undefined, actionFailureCause);
  }
  // A refused Agent keeps its runtime issue; the installer's reason stands beside it.
  if (actionFailureCause && !launch && !provider
    && !('agentId' in refusal && refusal.agentId)) {
    return new WorkflowSessionCompositionError(code, code, undefined, undefined, undefined, actionFailureCause);
  }
  const failureCause = { phase: 'client_start' as const, failureReason: 'unknown' as const,
    code, retryable: refusal.retryable, ...(launch?.failureCause ?? providerCause) };
  const runtimeIssueV1 = projectSessionRuntimeIssueMetadataV1({ v: 1, scope: 'primary_session', status: 'failed',
    code, source: failureCause.failureReason === 'usage_limit' ? 'usage_limit' : 'unknown', occurredAt, failureCause,
    ...('agentId' in refusal && refusal.agentId ? { agentId: refusal.agentId } : {}) });
  // The Session creator has already projected the explanation for the requester.
  const diagnostic = launch && ((launch.failureCause?.failureReason === 'unclassified_provider_error'
      && launch.failureCause.providerErrorMessage) || launch.spawnFailure || launch.childExit)
    ? launch.message : undefined;
  const message = launch?.code === 'acp_permission_intent_unsupported' ? launch.message
    : launch?.spawnFailure?.errno === WINDOWS_TERMINAL_ACCESS_FAILURE.spawnFailure.errno
      ? WINDOWS_TERMINAL_ACCESS_FAILURE.errorMessage : diagnostic ?? code;
  const runtimeIssue = diagnostic && runtimeIssueV1.failureCause
    ? { ...runtimeIssueV1, failureCause: { ...runtimeIssueV1.failureCause, providerErrorMessage: message } }
    : runtimeIssueV1;
  // A Session row can exist before its runtime is refused at pool admission.
  const emptyPoolRef = code === POOL_WITHOUT_ACCOUNT ? launch?.connectedAccountPool?.emptyPoolRef : undefined;
  const details = emptyPoolRef ? { code: POOL_WITHOUT_ACCOUNT, poolRef: emptyPoolRef } as const
    : provider?.missingPresetSecret
      ? { code: 'provider_secret_missing' as const, missingPresetSecret: provider.missingPresetSecret } : undefined;
  return new WorkflowSessionCompositionError(code, message, details, undefined, runtimeIssue, actionFailureCause);
}

/** Both live observation and cold recovery consume the original operation's typed result. */
export function readWorkflowSessionStartupError(operation: ActionOperationSnapshotV1, poolMachineId?: string): WorkflowSessionCompositionError | (Error & Readonly<{ code: string }>) {
  const result = SessionSpawnNewActionResultV1Schema.safeParse(operation.result);
  if (result.success && result.data.type === 'error') {
    return workflowSessionStartupRefusalError(result.data, operation.settledAt ?? operation.createdAt, poolMachineId === operation.scope.machineId ? poolMachineId : undefined);
  }
  const code = operation.error?.errorCode ?? 'workflow_session_startup_unavailable';
  const unavailable = poolMachineId && poolMachineId === operation.scope.machineId
    && readWorkflowSessionTargetUnavailable(poolMachineId, code, operation.error?.effectAttempted);
  if (unavailable) return unavailable;
  // A failed observer is not proof that its native launch retired. Only the
  // creator's typed refusal or exact retirement can close Workflow custody.
  if (code === SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED) {
    return Object.assign(new Error(operation.error?.error ?? code), { code });
  }
  if (code === 'account_settings_unavailable') {
    return Object.assign(new WorkflowSessionCompositionError(code), { retryable: true as const });
  }
  const refusal = readActionFailurePresentationV1(code, operation.error?.details)?.startRefusal;
  return new WorkflowSessionCompositionError(code, operation.error?.error ?? code, refusal, undefined, undefined,
    operation.error?.failureCause);
}

/** Only the creator's typed response settles a definite startup refusal. */
export function rethrowWorkflowSessionStartupFailure(error: unknown, spawnNonce?: string, machineId?: string): never {
  if (error instanceof Error && 'code' in error && error.code === SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED
    && 'details' in error && error.details && typeof error.details === 'object') {
    const details = error.details;
    const response = 'spawnResponse' in details ? details.spawnResponse : undefined;
    const retired = SessionLaunchRetiredV1Schema.safeParse('errorDetail' in details ? details.errorDetail
      : response && typeof response === 'object' && 'errorDetail' in response ? response.errorDetail : undefined);
    if (retired.success && retired.data.spawnNonce === spawnNonce) {
      throw new WorkflowSessionCompositionError(error.code, error.code, undefined, retired.data);
    }
  }
  const refusal = readWorkflowSessionStartupRefusal(error);
  if (refusal) throw workflowSessionStartupRefusalError(refusal, Date.now(), machineId);
  // Transport loss and nonce observation remain unresolved; a definite daemon
  // refusal retains its code through the Workflow's existing failure presenter.
  if (error instanceof Error && 'code' in error && 'details' in error
    && typeof error.code === 'string' && isDefiniteSpawnPreAdmissionRejection(error.code)) {
    const response = error.details;
    if (response && typeof response === 'object' && 'type' in response && response.type === 'error'
      && 'errorCode' in response && response.errorCode === error.code) {
      throw new WorkflowSessionCompositionError(error.code, error.code, undefined, undefined, undefined,
        projectActionFailureCauseV1(error, 'session.spawn_new', { allowUnknownErrorCode: true }));
    }
  }
  throw error;
}

export function isWorkflowEmptyPoolStartupFailure(error: ReturnType<typeof readWorkflowSessionStartupError>): boolean {
  const details = error instanceof WorkflowSessionCompositionError ? error.details : undefined;
  return details !== undefined && 'code' in details && details.code === POOL_WITHOUT_ACCOUNT;
}

export function readFailedWorkflowSessionStartup(
  execution: WorkflowProgressEnvelopeV1['execution'], accountId?: string,
): ActionOperationSnapshotV1 | undefined {
  if (execution?.kind !== 'action' || execution.actionId !== 'session.spawn_new' || execution.awaitedOperations?.length !== 1) return undefined;
  const output = execution.output;
  return readRetainedWorkflowSessionStartupFailure(
    output && typeof output === 'object' && 'operation' in output ? output.operation : undefined,
    execution.awaitedOperations[0]!, execution.actionRequestId, accountId,
  );
}

/** Terminal startup failure remains a fact after its process-local owner retires. */
export function readRetainedWorkflowSessionStartupFailure(
  snapshot: unknown, address: ActionCompletionOperation, creationKey: string, accountId?: string,
): ActionOperationSnapshotV1 | undefined {
  const parsed = ActionOperationSnapshotV1Schema.safeParse(snapshot);
  return parsed.success && parsed.data.state === 'failed' && parsed.data.operationId === address.operationId
    && parsed.data.actionId === 'session.spawn_new' && parsed.data.scope.machineId === address.machineId
    && parsed.data.requestId === creationKey
    && (accountId === undefined || parsed.data.scope.accountId === accountId)
    && readWorkflowSessionStartupError(parsed.data) instanceof WorkflowSessionCompositionError ? parsed.data : undefined;
}
