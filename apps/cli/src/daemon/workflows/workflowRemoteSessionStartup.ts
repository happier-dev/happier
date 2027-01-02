import type { ActionCompletionOperation } from '@happier-dev/protocol/actions/actionCompletion';
import {
  ActionOperationAcceptedResultSchema,
  isActionOutcomeUnknownErrorCodeV1,
  projectActionFailureCauseV1,
  type ActionExecuteResult,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionOperationCancelV1ResponseSchema, ActionOperationSnapshotV1Schema, type ActionOperationGetV1ResponseSchema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionSpawnNewActionIdV1';
import { SessionSpawnNewActionResultV1Schema, projectSessionSpawnNewRefusalFailureV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readDeferredWorkflowSessionStartupApprovalV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readRequesterHomeWithinActionLifetime } from '@/daemon/sessionEncryption/requesterCurrentness';
import { stopsWorkflowOwnedWork } from './coordinator';
import type { WorkflowRemoteSessionStartup } from './sessionStepExecutor';
import { WorkflowSessionCompositionError } from './workflowConversation';
import {
  readRetainedWorkflowSessionStartupFailure, readWorkflowCommittedStartupShutdown, readWorkflowSessionStartupError,
  readWorkflowSessionPlacementRefusal, readWorkflowSessionTargetUnavailable, retryWorkflowSessionStartupForCapacity,
} from './workflowSessionStartupFailure';

type StartupRequest = Parameters<WorkflowRemoteSessionStartup>[0];
type StartupObservation = ReturnType<typeof ActionOperationGetV1ResponseSchema.parse>;

/** Observe the ordinary startup on the Machine that owns it. */
export function createWorkflowRemoteSessionStartup(deps: Readonly<{
  accountId: string;
  /** Once delivery starts, transport failures are returned as an unknown outcome. */
  dispatch: (request: StartupRequest) => Promise<ActionExecuteResult>;
  observe: (address: ActionCompletionOperation, mode: 'get' | 'review' | 'terminal', signal?: AbortSignal) => Promise<StartupObservation>;
  cancel: (address: ActionCompletionOperation) => Promise<unknown>;
  observeApproval?: (request: Readonly<{ artifactId: string; machineId: string; requestId: string; signal?: AbortSignal }>) => Promise<ActionExecuteResult>;
  discover: (request: Readonly<{ machineId: string; runId: string; creationKey: string; signal?: AbortSignal }>) => Promise<string | null>;
}>): WorkflowRemoteSessionStartup {
  const observeStart = async (request: StartupRequest) => {
    const { creationKey, executionTarget: { serverId, machineId } } = request.input;
    const { executionRunWorkflowRunId: runId, signal } = request.context;
    if (!runId || !creationKey) throw new WorkflowSessionCompositionError('workspace_conflict');
    const discover = async () => {
      signal?.throwIfAborted();
      try {
        return await deps.discover({ machineId, runId, creationKey, signal });
      } catch {
        signal?.throwIfAborted();
        throw new WorkflowSessionCompositionError('workflow_startup_discovery_unavailable');
      }
    };
    const poolMachineId = request.poolMachineId;
    const throwStartupInterruption = (result: unknown) => {
      const parsed = SessionSpawnNewActionResultV1Schema.safeParse(result);
      if (parsed.success && parsed.data.type === 'error') {
        const interruption = readWorkflowCommittedStartupShutdown(parsed.data)
          ?? readWorkflowSessionPlacementRefusal(parsed.data, poolMachineId);
        if (interruption) throw interruption;
      }
    };
    const effectResult = (result: unknown) => {
      const session = SessionSpawnNewActionResultV1Schema.safeParse(result);
      if (session.success && session.data.type === 'error') {
        throwStartupInterruption(session.data);
        const refusal = projectSessionSpawnNewRefusalFailureV1(session.data);
        throw new WorkflowSessionCompositionError(refusal.errorCode, refusal.error,
          undefined, undefined, undefined, refusal.failureCause);
      }
      if (session.success && session.data.type === 'success') {
        if (!('machineId' in session.data.executionTarget) || session.data.executionTarget.machineId !== machineId) {
          throw new WorkflowSessionCompositionError('workspace_conflict');
        }
        return session.data.sessionId;
      }
      return undefined;
    };
    let address = request.retainedOperation;
    if (!address && !request.observationOnly) {
      signal?.throwIfAborted();
      // Delivery returns transport ambiguity as an outcome. Throws here are preparation reads.
      const result = poolMachineId
        ? await readRequesterHomeWithinActionLifetime(() => deps.dispatch(request), signal)
        : await deps.dispatch(request);
      if (!result.ok && !isActionOutcomeUnknownErrorCodeV1(result.errorCode)) {
        const unavailable = poolMachineId && readWorkflowSessionTargetUnavailable(poolMachineId, result.errorCode, result.effectAttempted);
        if (unavailable) throw unavailable;
        throwStartupInterruption(result.details);
        throw new WorkflowSessionCompositionError(result.errorCode, result.error, undefined, undefined, undefined, result.failureCause);
      }
      if (result.ok) {
        const sessionId = effectResult(result.result);
        if (sessionId) return sessionId;
        const accepted = ActionOperationAcceptedResultSchema.safeParse(result.result);
        const pending = SessionSpawnNewActionResultV1Schema.safeParse(result.result);
        const receipt = accepted.success ? accepted.data
          : pending.success && pending.data.type === 'pending' ? pending.data.operation : undefined;
        if (receipt) address = { key: 'startup', serverId, machineId: receipt.machineId, operationId: receipt.operationId };
      }
    }
    if (!address) {
      const sessionId = await discover();
      if (sessionId) return sessionId;
      throw new WorkflowSessionCompositionError('action_outcome_unknown');
    }
    const observedAddress = address;
    if (observedAddress.machineId !== machineId || observedAddress.serverId !== serverId) throw new WorkflowSessionCompositionError('workspace_conflict');
    const matchesStartup = (operation: ActionOperationSnapshotV1) => operation.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      && operation.operationId === observedAddress.operationId && operation.requestId === creationKey
      && operation.scope.machineId === machineId && operation.scope.accountId === deps.accountId;
    const read = async (mode: 'get' | 'review' | 'terminal') => {
      let observed: StartupObservation;
      try {
        observed = await deps.observe(observedAddress, mode, signal);
      } catch {
        signal?.throwIfAborted();
        return undefined;
      }
      if (observed.kind !== 'found') return undefined;
      const operation = observed.operation;
      if (!matchesStartup(operation)) throw new WorkflowSessionCompositionError('workspace_conflict');
      if (operation.state !== 'succeeded' || readDeferredWorkflowSessionStartupApprovalV1(operation)) await request.onObservation?.(operation);
      return operation;
    };
    try {
      signal?.throwIfAborted();
      let operation = await read('get');
      if (operation?.state === 'accepted' || operation?.state === 'running') {
        operation = await read('review');
        if (operation?.setupReview || operation?.progress?.kind === 'phase' && operation.progress.phase === 'waiting_for_approval') {
          operation = await read('terminal');
        }
      }
      if (!operation) {
        const retained = ActionOperationSnapshotV1Schema.safeParse(request.retainedOperationSnapshot);
        if (retained.success && matchesStartup(retained.data) && readDeferredWorkflowSessionStartupApprovalV1(retained.data)) {
          operation = retained.data;
        } else {
          operation = readRetainedWorkflowSessionStartupFailure(request.retainedOperationSnapshot, address, creationKey, deps.accountId);
        }
      }
      if (operation?.state === 'failed') throw readWorkflowSessionStartupError(operation, poolMachineId);
      if (operation?.state === 'cancelled') throw new WorkflowSessionCompositionError('cancelled');
      if (operation?.state === 'succeeded') {
        const approval = readDeferredWorkflowSessionStartupApprovalV1(operation);
        if (approval && !deps.observeApproval) throw new WorkflowSessionCompositionError('approval_context_unavailable');
        const settled = approval ? await deps.observeApproval!({ artifactId: approval.artifactId, machineId, requestId: creationKey, signal }) : undefined;
        if (settled && !settled.ok && !isActionOutcomeUnknownErrorCodeV1(settled.errorCode)) {
          const unavailable = poolMachineId && readWorkflowSessionTargetUnavailable(poolMachineId, settled.errorCode, settled.effectAttempted);
          if (unavailable) throw unavailable;
          throwStartupInterruption(settled.details);
          throw new WorkflowSessionCompositionError(settled.errorCode, settled.error, undefined, undefined, undefined, settled.failureCause);
        }
        const result = effectResult(settled?.ok ? settled.result : operation.result);
        if (result !== undefined) return result;
      }
      const sessionId = await discover();
      if (sessionId) return sessionId;
      throw new WorkflowSessionCompositionError('action_outcome_unknown');
    } catch (error) {
      if (!stopsWorkflowOwnedWork(signal)) throw error;
      const refusal = await Promise.resolve().then(() => deps.cancel(observedAddress)).then(answer => {
        const parsed = ActionOperationCancelV1ResponseSchema.safeParse(answer);
        if (!parsed.success) return { code: 'action_operation_cancellation_unavailable' };
        const { kind } = parsed.data;
        return kind === 'requested' || kind === 'already_settled' ? undefined : { code: kind };
      }, (failure: unknown) => failure ?? { code: 'action_operation_cancellation_unavailable' });
      if (error !== signal?.reason || refusal === undefined) throw error;
      const failureCause = projectActionFailureCauseV1(refusal, 'workflow.session_startup_stop', { allowUnknownErrorCode: true });
      throw new WorkflowSessionCompositionError('cancelled', 'cancelled', undefined, undefined, undefined, {
        ...failureCause, errorCode: failureCause.errorCode ?? 'action_operation_cancellation_unavailable',
      });
    }
  };

  return async request => {
    const { pendingPoolCapacityWait, waitForPoolCapacity } = request;
    if (pendingPoolCapacityWait && waitForPoolCapacity) {
      // The lead may have lost the reply after room returned. Keep the
      // Session the first dispatch committed before waiting for room again.
      const id = await observeStart({ ...request, retainedOperation: undefined, observationOnly: true })
        .catch(error => {
          if (error instanceof WorkflowSessionCompositionError && error.code === 'action_outcome_unknown') return undefined;
          throw error;
        });
      if (typeof id === 'string') return id;
      await waitForPoolCapacity(pendingPoolCapacityWait);
    }
    const retry = { ...request, retainedOperation: undefined, retainedOperationSnapshot: undefined, observationOnly: false };
    return await retryWorkflowSessionStartupForCapacity(
      retrying => observeStart(retrying || (pendingPoolCapacityWait && waitForPoolCapacity) ? retry : request),
      waitForPoolCapacity,
    );
  };
}
