import { convertBackendTargetRefV2ToV1 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ExecutionRunLifecycleV1, ExecutionRunPublicState } from '@happier-dev/protocol';
import { isExecutionRunTerminalStatus, isExecutionRunWaitingForReopen } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import type { PendingMessageRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { areExecutionRunBackendTargetsEqual } from './backendTargets';
import type { ExecutionRunState } from './executionRunTypes';

export type ResolvedExecutionRunLifecycle = Readonly<{
  projection: ExecutionRunLifecycleV1;
  unavailableReason?: 'not_resumable' | 'unsupported' | 'missing_resume_handle' | 'provider_state_missing' | 'explicit_resume_required';
}>;

export type ExecutionRunInputRefusal = 'execution_run_resume_required' | 'execution_run_input_required' | 'execution_run_not_running';

/** A return can continue live work or reopen a successfully resting bounded Run. */
export function resolveExecutionRunReturnAction(
  run: ExecutionRunState,
  controller: ExecutionRunController | null,
): PendingMessageRequestedActionV1 | Readonly<{ kind: 'recovering' }> | Readonly<{ kind: 'closed' }> {
  if (run.status === 'running') {
    if (run.runClass === 'bounded' && controller?.kind === 'backend' && controller.runtimeId !== null && !controller.boundedInput) {
      return { kind: 'recovering' };
    }
    return { v: 1, kind: 'enqueue' };
  }
  if (run.status !== 'succeeded' || run.runClass !== 'bounded') return { kind: 'closed' };
  const lifecycle = resolveExecutionRunLifecycle(run, controller).projection.state;
  if (lifecycle === 'recovering') return { kind: 'recovering' };
  return lifecycle === 'recoverable_with_input'
    ? { v: 2, kind: 'recover_execution_run' } : { kind: 'closed' };
}

/** Ordinary Send may only reopen a waiting Run. The host's projection decides which recovery to offer. */
export function readExecutionRunInputRefusal(
  run: Pick<ExecutionRunPublicState, 'status' | 'runClass' | 'lifecycle'>,
): ExecutionRunInputRefusal | null {
  if (!isExecutionRunTerminalStatus(run.status) || run.lifecycle?.state === 'recovering') return null;
  if (run.lifecycle?.state === 'recoverable') {
    return isExecutionRunWaitingForReopen(run) ? null : 'execution_run_resume_required';
  }
  return run.lifecycle?.state === 'recoverable_with_input' ? 'execution_run_input_required' : 'execution_run_not_running';
}

/** One host owner for current-controller and exact resume-handle lifecycle truth. */
export function resolveExecutionRunLifecycle(
  run: ExecutionRunState,
  controller: ExecutionRunController | null,
  operation: 'observe' | 'input' = 'observe',
): ResolvedExecutionRunLifecycle {
  // A failed or stopped Run's checkpoint permits explicit recovery, not ordinary input admission.
  // Keep that distinction here, including the terminal-publication/retirement gap.
  if (operation === 'input' && run.status !== 'running' && !isExecutionRunWaitingForReopen(run)) {
    return { projection: { v: 1, state: 'unavailable' }, unavailableReason: 'explicit_resume_required' };
  }
  if (controller && run.status === 'running' && !controller.cancelled && !controller.terminalMarkerWritePromise) {
    return { projection: { v: 1, state: 'current' } };
  }
  if (controller) {
    return { projection: { v: 1, state: 'recovering' } };
  }
  if (run.error?.code === 'execution_run_provider_state_missing') {
    return {
      projection: { v: 1, state: 'unavailable' },
      unavailableReason: 'provider_state_missing',
    };
  }
  if (run.retentionPolicy !== 'resumable') {
    return {
      projection: { v: 1, state: 'unavailable' },
      unavailableReason: 'not_resumable',
    };
  }

  const resumeHandle = run.resumeHandle;
  const targetMatches = Boolean(
    resumeHandle
    && areExecutionRunBackendTargetsEqual(
      convertBackendTargetRefV2ToV1(resumeHandle.backendTarget),
      run.backendTarget,
    ),
  );

  if (run.intent === 'voice_agent') {
    if (run.ioMode !== 'streaming' || !run.voiceAgentConfig) {
      return {
        projection: { v: 1, state: 'unavailable' },
        unavailableReason: 'unsupported',
      };
    }
    if (
      !targetMatches
      || (resumeHandle?.kind !== 'provider_session.v1' && resumeHandle?.kind !== 'voice_agent_sessions.v1')
    ) {
      return {
        projection: { v: 1, state: 'unavailable' },
        unavailableReason: 'missing_resume_handle',
      };
    }
    return { projection: { v: 1, state: 'recoverable' } };
  }

  if (!targetMatches || resumeHandle?.kind !== 'provider_session.v1') {
    return {
      projection: { v: 1, state: 'unavailable' },
      unavailableReason: 'missing_resume_handle',
    };
  }
  return {
    projection: {
      v: 1,
      state: run.runClass === 'bounded' ? 'recoverable_with_input' : 'recoverable',
    },
  };
}
