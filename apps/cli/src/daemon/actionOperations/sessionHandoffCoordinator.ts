import { SESSION_HANDOFF_PREPARE_TARGET_FAILURE_MESSAGE_MAX_LENGTH } from '@happier-dev/protocol/sessions/control/handoff/handoffStatus';
import { SessionHandoffPrepareTargetResponseSchema, SessionHandoffPrepareTargetResultGetSuccessResponseSchema, SessionHandoffAbortResponseSchema, SessionHandoffCommitResponseSchema, SessionHandoffStartResponseSchema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import { SESSION_HANDOFF_CANCELLATION_UNCONFIRMED_CODE, SessionHandoffSourceStoppedV1Schema } from '@happier-dev/protocol/sessions/control/handoff/handoffStatus';
import { isSessionStartOutcomeUnknownV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { projectActionFailureCauseV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { HandoffWorkspaceOutcomeV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { ActionExecuteResult, HandoffWorkspaceOutcomeV1, WorkspaceSyncCleanupWarningV1, SessionHandoffPrepareTargetResponse, SessionHandoffStatus, SessionHandoffStorageMode, HandoffWorkspaceActionV1, HandoffTargetReplacementApprovalV1 } from '@happier-dev/protocol';

import type { ActionOperationOwnerUpdate } from './actionOperationTypes';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type {
  PrepareWorkspaceSyncHandoffInput,
  WorkspaceSyncHandoffCommitted,
  WorkspaceSyncHandoffAdapter,
  WorkspaceSyncHandoffPrepared,
} from '@/workspaces/sync/workspaceSyncHandoffAdapter';

type Failure = Extract<ActionExecuteResult, { ok: false }>;
type RpcResult = unknown;

type HandoffInput = Readonly<{
  operationId?: string;
  sessionId: string;
  targetMachineId: string;
  targetPath?: string;
  targetDirectory?: Readonly<{ kind: 'managed' }>;
  targetSessionStorageMode?: SessionHandoffStorageMode;
  stateTransfer?: 'transfer' | 'existing';
  /** Canonical wire action. */
  workspaceAction?: HandoffWorkspaceActionV1;
  accountServerId?: string;
  targetReplacementApproval?: HandoffTargetReplacementApprovalV1;
  targetReplacementApprovalReceiptId?: string;
  targetReplacementApprovalActionInput?: unknown;
  workspaceSyncSourceRootPath?: string;
  workspaceSyncTargetRootPath?: string;
  workspaceSyncTargetSessionRelativeCwd?: string;
  workspaceSyncSourceWorkspaceRefId?: string;
  workspaceSyncTargetWorkspaceRefId?: string;
}>;

type SourceContext =
  | Readonly<{
      ok: true;
      sourceMachineId: string;
      sourceRootPath?: string;
      sessionStorageMode: SessionHandoffStorageMode;
    }>
  | Failure;

type CoordinatorInput = Readonly<{
  input: HandoffInput;
  signal: AbortSignal;
  start: () => Promise<ActionExecuteResult>;
  recap?: Readonly<{
    leave: () => Promise<Failure | null>;
    start: () => Promise<ActionExecuteResult>;
  }>;
  resolveSource: (sessionId: string, signal: AbortSignal) => Promise<SourceContext>;
  prepareTarget: (request: Readonly<Record<string, unknown>>, signal: AbortSignal) => Promise<RpcResult>;
  observePreparedTarget: (request: Readonly<{ handoffId: string; after?: SessionHandoffStatus }>,
    signal: AbortSignal, onStatus: (status: SessionHandoffStatus) => void) => Promise<RpcResult>;
  resumeTarget: (request: Readonly<{
    sessionId: string;
    targetMachineId: string;
    prepared: SessionHandoffPrepareTargetResponse;
  }>, signal: AbortSignal) => Promise<RpcResult>;
  confirmTarget: (request: Readonly<{
    sessionId: string;
    targetMachineId: string;
    handoffId: string;
  }>, signal: AbortSignal) => Promise<RpcResult>;
  commitTarget: (request: Readonly<{ machineId: string; handoffId: string; mode: 'target' }>, signal: AbortSignal) => Promise<RpcResult>;
  cleanupSource: (request: Readonly<{
    machineId: string;
    handoffId: string;
    mode: 'source_cleanup';
  }>, signal: AbortSignal) => Promise<RpcResult>;
  abort: (request: Readonly<{ machineId: string; handoffId: string; reason: string }>) => Promise<unknown>;
  publishOwnerUpdate: (update: ActionOperationOwnerUpdate) => void;
  workspaceSyncAdapter: WorkspaceSyncHandoffAdapter;
  acceptWorkspaceCopy?: () => void;
  /** The ingress-admitted requester; workspace preparation observes the other endpoint with its custody. */
  workspaceSyncContext?: RpcHandlerContext;
}>;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function readFailure(value: unknown, fallback: string): Failure | null {
  const record = asRecord(value);
  if (record?.ok !== false) return null;
  const errorCode = typeof record.errorCode === 'string' && record.errorCode.trim()
    ? record.errorCode.trim()
    : fallback;
  const failure = readActionFailureEnvelope({ ...record, errorCode })!;
  return { ...failure,
    ...(failure.failureCause !== undefined || errorCode === 'target_unavailable'
      ? { failureCause: projectActionFailureCauseV1(failure, `session.handoff.${fallback}`) } : {}) };
}

function readThrownFailure(error: unknown, fallback: string): Failure {
  const failure = readActionFailureEnvelope(error);
  const errorCode = failure?.errorCode ?? readActionErrorCodeV1(error) ?? fallback;
  // The preparation owner can throw the same refusal after cleanup, keeping the typed RPC reply in Error.cause.
  const cause = !failure && error instanceof Error ? readActionFailureEnvelope(error.cause) : null;
  const carried = failure ?? (cause?.errorCode === errorCode ? cause : null);
  const phase = `session.handoff.${fallback}`;
  if (carried) {
    return carried.failureCause !== undefined || carried.errorCode !== 'target_unavailable' ? carried
      : { ...carried, failureCause: projectActionFailureCauseV1(error, phase) };
  }
  const record = asRecord(error);
  const message = error instanceof Error && error.message.trim()
    ? error.message.trim()
    : typeof record?.error === 'string' && record.error.trim()
      ? record.error.trim()
      : errorCode;
  return readActionFailureEnvelope({ ...record, ok: false, errorCode, error: message,
    ...(record?.failureCause !== undefined || errorCode === 'target_unavailable'
      ? { failureCause: projectActionFailureCauseV1(error, phase) } : {}) })!;
}

function cleanupFailureMessage(error: unknown): string {
  if (error instanceof AggregateError) {
    return error.errors.map((failure) => cleanupFailureMessage(failure)).join('; ');
  }
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  const record = asRecord(error);
  return typeof record?.error === 'string' && record.error.trim()
    ? record.error.trim()
    : String(error);
}

function isPrepareObservationPending(errorCode: string): boolean {
  return errorCode === 'not_found' || errorCode === 'awaiting_user_resume';
}

function publishPhase(
  publishOwnerUpdate: CoordinatorInput['publishOwnerUpdate'],
  phase: string,
  label: string,
): void {
  publishOwnerUpdate({ progress: { phase, label } });
}

function publishTargetStatusProgress(
  publishOwnerUpdate: CoordinatorInput['publishOwnerUpdate'],
  status: SessionHandoffStatus,
): boolean {
  if (status.status === 'awaiting_user_resume') {
    publishPhase(publishOwnerUpdate, 'awaiting_user_resume', 'Waiting for Resume');
    return true;
  }
  const { progress } = status;
  if (!progress) return false;
  const labels: Readonly<Record<typeof progress.checkpoint, string>> = {
    scan_source: 'Scanning source workspace',
    plan: 'Planning workspace transfer',
    transfer_blobs: 'Transferring workspace',
    stage_target: 'Staging target workspace',
    apply: 'Applying workspace changes',
    import_session: 'Importing session state',
    finalize: 'Finalizing handoff',
  };
  const isSessionTransfer = progress.checkpoint === 'import_session'
    && typeof progress.planned.totalBytes === 'number'
    && progress.planned.totalBytes > 0
    && typeof progress.transferred.bytes === 'number'
    && progress.transferred.bytes < progress.planned.totalBytes;
  const label = isSessionTransfer ? 'Transferring session data' : labels[progress.checkpoint];
  if (
    (progress.checkpoint === 'transfer_blobs' || isSessionTransfer)
    && typeof progress.planned.totalBytes === 'number'
    && progress.planned.totalBytes > 0
    && typeof progress.transferred.bytes === 'number'
  ) {
    const relativePath = progress.current?.relativePath?.trim();
    publishOwnerUpdate({ progress: {
      phase: isSessionTransfer ? 'session_transfer' : 'workspace_transfer_blobs',
      current: Math.min(progress.transferred.bytes, progress.planned.totalBytes),
      total: progress.planned.totalBytes,
      label: relativePath ? `${label} · ${relativePath}` : label,
    } });
    return true;
  }
  publishPhase(publishOwnerUpdate, `workspace_${progress.checkpoint}`, label);
  return true;
}

async function abortBoth(
  input: CoordinatorInput,
  sourceMachineId: string,
  handoffId: string,
  reason: string,
): Promise<boolean> {
  const machineIds = [...new Set([input.input.targetMachineId, sourceMachineId])];
  const responses = await Promise.allSettled(machineIds.map((machineId) =>
    input.abort({ machineId, handoffId, reason }),
  ));
  return responses.every((response, index) => {
    if (response.status !== 'fulfilled') return false;
    if (reason === 'action_operation_cancelled' && machineIds[index] !== sourceMachineId
      && readActionErrorCodeV1(response.value) === 'not_found') return true;
    const parsed = SessionHandoffAbortResponseSchema.safeParse(response.value);
    return parsed.success && parsed.data.status.status === 'aborted';
  });
}

/**
 * Projects the adapter's committed result onto the one strict terminal outcome
 * the Action result carries to the UI. Copy materialization, relationship
 * creation versus reuse, the engine status observed at commit, and post-commit
 * cleanup debt are all preserved here rather than being flattened into an
 * untyped bag or a second workspace store.
 */
function buildWorkspaceOutcome(
  committed: WorkspaceSyncHandoffCommitted | undefined,
  cleanupWarning: WorkspaceSyncCleanupWarningV1 | null,
): HandoffWorkspaceOutcomeV1 {
  if (!committed || committed.kind === 'none') return { kind: 'none' };
  const shared = {
    ...(committed.status === undefined ? {} : { status: committed.status }),
    ...(cleanupWarning ? { cleanupWarning } : {}),
  };
  if (committed.kind === 'copy_once') {
    return HandoffWorkspaceOutcomeV1Schema.parse({
      kind: 'copied',
      operationId: committed.operationId,
      ...shared,
    });
  }
  if (committed.kind === 'linked_workspace') {
    return HandoffWorkspaceOutcomeV1Schema.parse({
      kind: 'linked_workspace',
      traversed: committed.traversed,
      ...(cleanupWarning ? { cleanupWarning } : {}),
    });
  }
  if (!committed.relationshipId) return { kind: 'none' };
  return HandoffWorkspaceOutcomeV1Schema.parse({
    kind: 'relationship',
    relationshipId: committed.relationshipId,
    created: committed.relationshipCreated ?? committed.kind === 'create_relationship',
    ...shared,
  });
}

export async function coordinateTrackedSessionHandoff(
  input: CoordinatorInput,
): Promise<ActionExecuteResult> {
  let cancellationSourceMachineId: string | null = null;
  let cancellationHandoffId: string | null = null;
  let cancellationClosed = false;
  let sourceStopped = false;
  let preparedWorkspace: WorkspaceSyncHandoffPrepared | undefined;
  let finalizedWorkspace: WorkspaceSyncHandoffCommitted | undefined;
  let committedTarget: Readonly<{ handoffId: string; status: SessionHandoffStatus }> | null = null;
  let committedWorkspaceOutcome: HandoffWorkspaceOutcomeV1 | null = null;
  let workspaceAbortFailure: unknown;
  const workspaceOperationId = input.input.operationId?.trim() ?? '';
  const abortWorkspace = async (): Promise<void> => {
    if (!preparedWorkspace) return;
    const prepared = preparedWorkspace;
    preparedWorkspace = undefined;
    try {
      await input.workspaceSyncAdapter.abort({
        operationId: workspaceOperationId,
        prepared,
      });
    } catch (error) {
      workspaceAbortFailure = error;
    }
  };
  const withWorkspaceAbortFailure = <T extends Failure>(failure: T): T => workspaceAbortFailure === undefined
    ? failure
    : {
        ...failure,
        error: `${failure.error}; workspace cleanup failed: ${cleanupFailureMessage(workspaceAbortFailure)}`,
      };
  try {
  const source = await input.resolveSource(input.input.sessionId, input.signal);
  input.signal.throwIfAborted();
  if (!source.ok) return source;
  cancellationSourceMachineId = source.sourceMachineId;

  // The handoff seed copies managed folders. Workspace Sync owns copies between explicit paths.
  const usesManagedSeed = input.input.targetDirectory?.kind === 'managed';
  const workspaceSyncAction = usesManagedSeed ? undefined : input.input.workspaceAction;

  if (input.input.stateTransfer === 'existing') {
    if (workspaceSyncAction && workspaceSyncAction.kind !== 'none') {
      return { ok: false, errorCode: 'invalid_input', error: 'Existing session state requires no workspace transfer.' };
    }
    if (input.input.targetDirectory?.kind === 'managed' || !(input.input.targetPath ?? source.sourceRootPath)) {
      return { ok: false, errorCode: 'existing_session_state_unavailable', error: 'The target session directory is unavailable. Turn session data transfer on.' };
    }
  }

  const finalizeWorkspace = async (): Promise<Failure | null> => {
    if (!preparedWorkspace) return null;
    publishPhase(input.publishOwnerUpdate, 'finalizing_workspace', workspaceSyncAction?.kind === 'linked_workspace'
      ? 'Updating linked destination'
      : 'Finalizing workspace');
    try {
      finalizedWorkspace = await input.workspaceSyncAdapter.finalize({
        operationId: workspaceOperationId,
        prepared: preparedWorkspace,
        signal: input.signal,
      });
      return null;
    } catch (error) {
      if (input.signal.aborted) throw error;
      return readThrownFailure(error, 'workspace_sync_finalize_failed');
    }
  };

  const commitWorkspace = async (completionSignal: AbortSignal): Promise<{
    outcome: HandoffWorkspaceOutcomeV1;
  }> => {
    if (!preparedWorkspace) return { outcome: { kind: 'none' } };
    try {
      const committed = await input.workspaceSyncAdapter.commit({
        operationId: workspaceOperationId,
        prepared: preparedWorkspace,
        signal: completionSignal,
      });
      return { outcome: buildWorkspaceOutcome(committed, null) };
    } catch (error) {
      // Durable relationship publication completed during finalize and target
      // custody is committed. Only fence release remains.
      const failure = readThrownFailure(error, 'workspace_sync_commit_failed');
      return { outcome: buildWorkspaceOutcome(finalizedWorkspace, { code: failure.errorCode, message: failure.error }) };
    } finally {
      preparedWorkspace = undefined;
    }
  };

  // Workspace preparation is intentionally before source stop (start()). The adapter owns
  // bootstrap/readiness and never falls back to the retired replication engine.
  if (
    workspaceSyncAction
    && workspaceSyncAction.kind !== 'none'
  ) {
    const sourceWorkspaceRefId = input.input.workspaceSyncSourceWorkspaceRefId?.trim();
    const targetWorkspaceRefId = input.input.workspaceSyncTargetWorkspaceRefId?.trim();
    if (!workspaceOperationId || (
      (workspaceSyncAction.kind === 'relationship' || workspaceSyncAction.kind === 'linked_workspace')
      && (!sourceWorkspaceRefId || !targetWorkspaceRefId)
    )) {
      return {
        ok: false,
        errorCode: 'workspace_ref_not_ready',
        error: 'workspace_ref_not_ready',
      };
    }
    const sourceRootPath = input.input.workspaceSyncSourceRootPath?.trim();
    const targetRootPath = input.input.workspaceSyncTargetRootPath?.trim();
    if (!sourceRootPath || !targetRootPath) {
      return {
        ok: false,
        errorCode: 'workspace_root_unsafe',
        error: 'workspace_root_unsafe',
      };
    }
    const workspaceInput: PrepareWorkspaceSyncHandoffInput = {
      operationId: workspaceOperationId,
      ...(input.input.accountServerId ? { accountServerId: input.input.accountServerId } : {}),
      ...(input.input.targetReplacementApproval ? { targetReplacementApproval: input.input.targetReplacementApproval } : {}),
      ...(input.input.targetReplacementApprovalReceiptId ? {
        targetReplacementApprovalReceiptId: input.input.targetReplacementApprovalReceiptId,
      } : {}),
      ...(input.input.targetReplacementApprovalActionInput ? {
        targetReplacementApprovalActionInput: input.input.targetReplacementApprovalActionInput,
      } : {}),
      action: workspaceSyncAction,
      sourceMachineId: source.sourceMachineId,
      sourceSessionId: input.input.sessionId,
      targetMachineId: input.input.targetMachineId,
      ...(sourceWorkspaceRefId ? { sourceWorkspaceRefId } : {}),
      ...(targetWorkspaceRefId ? { targetWorkspaceRefId } : {}),
      sourceRootPath,
      targetRootPath,
      signal: input.signal,
      onTargetAbortFailure: (error) => { workspaceAbortFailure = error; },
      ...(workspaceSyncAction.kind === 'copy_once' ? { onCopyStarted: () => {
        if (input.signal.aborted) return;
        publishPhase(input.publishOwnerUpdate, 'workspace_copy', 'Copying workspace');
        input.acceptWorkspaceCopy?.();
      } } : {}),
    };
    try {
      if (workspaceSyncAction.kind === 'linked_workspace') {
        publishPhase(input.publishOwnerUpdate, 'preparing_linked_workspace', 'Updating linked workspace');
      }
      preparedWorkspace = input.workspaceSyncContext
        ? await input.workspaceSyncAdapter.prepare(workspaceInput, undefined, input.workspaceSyncContext)
        : await input.workspaceSyncAdapter.prepare(workspaceInput);
    } catch (error) {
      if (input.signal.aborted) throw error;
      return withWorkspaceAbortFailure(readThrownFailure(error, 'workspace_sync_prepare_failed'));
    }
  }

  if (input.recap) {
    const settleRecapFailure = async (failure: Failure): Promise<Failure> => {
      await abortWorkspace();
      const settled = withWorkspaceAbortFailure(failure);
      if (!sourceStopped) return settled;
      return {
        ...settled,
        details: { ...asRecord(settled.details), handoffRecovery: { kind: 'session_handoff_source_stopped' } },
      };
    };
    input.signal.throwIfAborted();
    const refused = await input.recap.leave();
    if (refused) return await settleRecapFailure(refused);
    sourceStopped = true;
    const finalizationFailure = await finalizeWorkspace();
    if (finalizationFailure) return finalizationFailure.errorCode === 'indeterminate'
      ? finalizationFailure : await settleRecapFailure(finalizationFailure);
    input.signal.throwIfAborted();
    cancellationClosed = true;
    input.publishOwnerUpdate({ cancellation: 'unsupported', progress: { phase: 'resuming_target', label: 'Starting target session' } });
    const target = await input.recap.start().catch((): Failure => ({
      // A missing reply may mean the App already started the Session. Keep the
      // finalized workspace so that Session can use it.
      ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown',
    }));
    if (!target.ok) {
      if (target.effectAttempted !== false && (isSessionStartOutcomeUnknownV1(target.errorCode)
        || target.errorCode === SPAWN_SESSION_ERROR_CODES.CANCELLED)) {
        const { outcome } = await commitWorkspace(new AbortController().signal);
        return { ...target, details: { ...asRecord(target.details), workspace: outcome } };
      }
      return await settleRecapFailure(target);
    }
    const handoffId = workspaceOperationId;
    committedTarget = { handoffId, status: { handoffId, status: 'completed', phase: 'finalizing', recoveryActions: [] } };
    const { outcome } = await commitWorkspace(new AbortController().signal);
    committedWorkspaceOutcome = outcome;
    return { ok: true, result: { ...committedTarget, workspace: outcome } };
  }

  publishPhase(input.publishOwnerUpdate, 'packaging_session_state', 'Preparing session state');
  const startedAction = await input.start();
  const startedFailure = startedAction.ok
    ? readFailure(startedAction.result, 'session_handoff_start_failed')
    : startedAction;
  if (startedFailure) {
    sourceStopped = SessionHandoffSourceStoppedV1Schema.safeParse(asRecord(startedFailure.details)?.handoffRecovery).success;
    input.signal.throwIfAborted();
    await abortWorkspace();
    const settled = withWorkspaceAbortFailure(startedFailure);
    if (sourceStopped) {
      input.publishOwnerUpdate({ outcome: settled });
    }
    return settled;
  }
  const started = SessionHandoffStartResponseSchema.safeParse(startedAction.ok ? startedAction.result : undefined);
  if (!started.success) {
    await abortWorkspace();
    return withWorkspaceAbortFailure({ ok: false, errorCode: 'session_handoff_start_invalid', error: 'session_handoff_start_invalid' });
  }

  const handoffId = started.data.handoffId;
  cancellationHandoffId = handoffId;
  input.publishOwnerUpdate({
    domainRef: { kind: 'handoff', id: handoffId, targetMachineId: input.input.targetMachineId },
    progress: { phase: 'preparing_target', label: 'Preparing target' },
  });

  sourceStopped = started.data.status.recoveryActions.includes('restart_on_source');
  const settleFailedCutover = async (failure: Failure): Promise<Failure> => {
    await abortWorkspace();
    const acknowledged = await abortBoth(input, source.sourceMachineId, handoffId, failure.errorCode);
    const settled = withWorkspaceAbortFailure(failure);
    // Once launch may have begun, a rejected or lost abort cannot establish
    // that it is safe to offer recovery while the target outcome is uncertain.
    if (sourceStopped && (!cancellationClosed || acknowledged)) {
      const withRecovery = {
        ...settled,
        details: { ...asRecord(settled.details), handoffRecovery: { kind: 'session_handoff_source_stopped' } },
      };
      input.publishOwnerUpdate({ outcome: withRecovery });
      if (settled.errorCode === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING) return withRecovery;
    }
    return settled;
  };

  const workspaceFinalizationFailure = await finalizeWorkspace();
  if (workspaceFinalizationFailure) {
    // A lost publication answer retains the operation authority for retry.
    return workspaceFinalizationFailure.errorCode === 'indeterminate'
      ? workspaceFinalizationFailure : await settleFailedCutover(workspaceFinalizationFailure);
  }

  // The target can't run the Session before the launch, so a lost answer settles like a refusal.
  const readLostAnswer = (error: unknown): Failure => {
    input.signal.throwIfAborted();
    return readThrownFailure(error, 'session_handoff_prepare_failed');
  };
  const preparedRaw = await input.prepareTarget({
    handoffId,
    ...(input.input.stateTransfer ? { stateTransfer: input.input.stateTransfer } : {}),
    sessionId: input.input.sessionId,
    sourceMachineId: source.sourceMachineId,
    targetMachineId: input.input.targetMachineId,
    ...(input.input.targetDirectory?.kind === 'managed'
      ? { targetDirectory: input.input.targetDirectory, operationId: input.input.operationId }
      : { targetPath: input.input.targetPath ?? started.data.targetPath }),
    ...(input.input.workspaceSyncTargetRootPath
      && input.input.workspaceSyncTargetSessionRelativeCwd !== undefined
      ? {
          workspaceRootPath: input.input.workspaceSyncTargetRootPath,
          workspaceSessionRelativeCwd: input.input.workspaceSyncTargetSessionRelativeCwd,
        }
      : {}),
    // V3 retains this wire field. The receiving daemon selects the carrier at prepare time.
    negotiatedTransportStrategy: 'direct_peer',
    sourceSessionStorageMode: source.sessionStorageMode,
    ...(input.input.targetSessionStorageMode
      ? { targetSessionStorageMode: input.input.targetSessionStorageMode }
      : {}),
    ...(started.data.handoffMetadataV2 ? { handoffMetadataV2: started.data.handoffMetadataV2 } : {}),
    ...(workspaceSyncAction ? { workspaceAction: workspaceSyncAction } : {}),
  }, input.signal).catch(readLostAnswer);
  input.signal.throwIfAborted();
  const prepareFailure = readFailure(preparedRaw, 'session_handoff_prepare_failed');
  if (prepareFailure && !isPrepareObservationPending(prepareFailure.errorCode)) {
    return await settleFailedCutover(prepareFailure);
  }

  let prepared = SessionHandoffPrepareTargetResponseSchema.safeParse(preparedRaw);
  if (prepared.success) publishTargetStatusProgress(input.publishOwnerUpdate, prepared.data.status);
  if (!prepared.success || prepared.data.status.status !== 'ready_for_cutover'
    || !prepared.data.resume || !prepared.data.remoteSessionId || !prepared.data.directSource) {
    input.signal.throwIfAborted();
    const resultRaw = await input.observePreparedTarget({
      handoffId, ...(prepared.success ? { after: prepared.data.status } : {}),
    }, input.signal, status => {
      if (!publishTargetStatusProgress(input.publishOwnerUpdate, status)) {
        publishPhase(input.publishOwnerUpdate, 'preparing_target', status.phase);
      }
    }).catch(readLostAnswer);
    input.signal.throwIfAborted();
    const resultFailure = readFailure(resultRaw, 'session_handoff_prepare_failed');
    if (resultFailure) return await settleFailedCutover(resultFailure);
    const result = SessionHandoffPrepareTargetResultGetSuccessResponseSchema.safeParse(resultRaw);
    prepared = SessionHandoffPrepareTargetResponseSchema.safeParse(result.success ? result.data : resultRaw);
  }
  if (!prepared.success || prepared.data.status.status !== 'ready_for_cutover'
    || !prepared.data.resume || !prepared.data.remoteSessionId || !prepared.data.directSource) {
    return await settleFailedCutover({ ok: false, errorCode: 'session_handoff_prepare_invalid', error: 'session_handoff_prepare_invalid' });
  }

  input.signal.throwIfAborted();
  // Resume publishes replacement runtime metadata during startup. There is no rollback
  // contract after binding begins, so late cancellation must finish custody and commit.
  cancellationClosed = true;
  input.publishOwnerUpdate({ cancellation: 'unsupported', progress: { phase: 'resuming_target', label: 'Resuming target session' } });
  const completionSignal = new AbortController().signal;
  const resumed = await input.resumeTarget({
    sessionId: input.input.sessionId,
    targetMachineId: input.input.targetMachineId,
    prepared: prepared.data,
  }, completionSignal);
  const resumeFailure = readFailure(resumed, 'session_handoff_resume_failed');
  if (resumeFailure || asRecord(resumed)?.ok !== true) {
    const failure = resumeFailure ?? {
      ok: false as const,
      errorCode: 'session_handoff_resume_failed',
      error: 'session_handoff_resume_failed',
    };
    return await settleFailedCutover(failure);
  }

  publishPhase(input.publishOwnerUpdate, 'confirming_target', 'Confirming target custody');
  const confirmed = await input.confirmTarget({
    sessionId: input.input.sessionId,
    targetMachineId: input.input.targetMachineId,
    handoffId,
  }, completionSignal);
  const confirmFailure = readFailure(confirmed, 'session_handoff_target_unconfirmed');
  if (confirmFailure || asRecord(confirmed)?.ok !== true) {
    const failure = confirmFailure ?? {
      ok: false as const,
      errorCode: 'session_handoff_target_unconfirmed',
      error: 'session_handoff_target_unconfirmed',
    };
    return await settleFailedCutover(failure);
  }

  publishPhase(input.publishOwnerUpdate, 'committing_target', 'Committing target');
  const committed = await input.commitTarget({
    machineId: input.input.targetMachineId,
    handoffId,
    mode: 'target',
  }, completionSignal);
  const commitFailure = readFailure(committed, 'session_handoff_commit_failed');
  const committedResponse = SessionHandoffCommitResponseSchema.safeParse(committed);
  if (commitFailure || !committedResponse.success) {
    const failure = commitFailure ?? {
      ok: false as const,
      errorCode: 'session_handoff_commit_invalid',
      error: 'session_handoff_commit_invalid',
    };
    return await settleFailedCutover(failure);
  }
  committedTarget = committedResponse.data;

  const cleanupSource = async () => {
    try {
      publishPhase(input.publishOwnerUpdate, 'cleaning_source', 'Cleaning up source');
      const cleanup = await input.cleanupSource({
        machineId: source.sourceMachineId,
        handoffId,
        mode: 'source_cleanup',
      }, completionSignal);
      const cleanupFailure = readFailure(cleanup, 'session_handoff_source_cleanup_failed');
      const cleanupResponse = SessionHandoffCommitResponseSchema.safeParse(cleanup);
      if (cleanupFailure || !cleanupResponse.success) {
        return {
          code: 'source_cleanup_failed',
          message: cleanupFailure?.error ?? 'session_handoff_source_cleanup_invalid',
        };
      }
      return cleanupResponse.data.warning;
    } catch (error) {
      // Source cleanup is an idempotent source-side commit. Its failure is
      // cleanup debt and never aborts the already committed target.
      return {
        code: 'source_cleanup_failed',
        message: readThrownFailure(error, 'session_handoff_source_cleanup_failed').error,
      };
    }
  };
  const [workspace, cleanupWarning] = await Promise.all([commitWorkspace(completionSignal), cleanupSource()]);
  const cutoverWarning = cleanupWarning ?? committedResponse.data.warning;
  const importWarning = prepared.data.warning;
  const warning = importWarning && cutoverWarning
    ? { ...importWarning, message: `${importWarning.message} ${cutoverWarning.message}`.slice(0, SESSION_HANDOFF_PREPARE_TARGET_FAILURE_MESSAGE_MAX_LENGTH) }
    : importWarning ?? cutoverWarning;
  committedWorkspaceOutcome = usesManagedSeed
    ? { kind: 'copied', operationId: workspaceOperationId }
    : workspace.outcome;

  return {
    ok: true,
    result: {
      handoffId,
      status: committedResponse.data.status,
      workspace: committedWorkspaceOutcome,
      ...(warning ? { warning } : {}),
    },
  };
  } catch (error) {
    if (committedTarget) {
      // Target custody is irreversible at this point. Any later failure leaves
      // only idempotent source/fence cleanup debt; it must never re-enter the
      // pre-commit abort path and terminate the now-authoritative target.
      const cleanupFailure = readThrownFailure(error, 'session_handoff_source_cleanup_failed');
      return {
        ok: true,
        result: {
          handoffId: committedTarget.handoffId,
          status: committedTarget.status,
          ...(committedWorkspaceOutcome ? { workspace: committedWorkspaceOutcome } : {}),
          warning: {
            code: 'source_cleanup_failed',
            message: cleanupFailure.error,
          },
        },
      };
    }
    if (!input.signal.aborted || cancellationClosed) {
      await abortWorkspace();
      if (workspaceAbortFailure !== undefined) {
        throw Object.assign(
          new AggregateError([error, workspaceAbortFailure], 'Session handoff and workspace cleanup both failed'),
          { cause: error },
        );
      }
      throw error;
    }
    const interruptedCommand = readActionErrorCodeV1(error) === 'indeterminate';
    // Publishing a relationship may have committed even if the answer was lost.
    // Keep its retry authority until the relationship owner can resolve that outcome.
    const retainRelationship = interruptedCommand && !finalizedWorkspace && preparedWorkspace?.kind === 'create_relationship';
    if (!retainRelationship) await abortWorkspace();
    const acknowledged = !cancellationSourceMachineId || !cancellationHandoffId || await abortBoth(
      input,
      cancellationSourceMachineId,
      cancellationHandoffId,
      'action_operation_cancelled',
    );
    const cleanupUnconfirmed = retainRelationship || !acknowledged || workspaceAbortFailure !== undefined;
    return {
      ok: false,
      errorCode: 'cancelled',
      error: 'cancelled',
      ...(interruptedCommand || cleanupUnconfirmed || sourceStopped ? {
        details: {
          ...(interruptedCommand ? { interruptedCommand: 'indeterminate' } : {}),
          ...(cleanupUnconfirmed ? { warning: SESSION_HANDOFF_CANCELLATION_UNCONFIRMED_CODE } : {}),
          ...(sourceStopped ? { handoffRecovery: { kind: 'session_handoff_source_stopped' } } : {}),
        },
      } : {}),
    };
  }
}
