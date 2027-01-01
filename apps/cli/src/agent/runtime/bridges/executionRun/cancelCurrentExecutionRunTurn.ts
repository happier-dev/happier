import type { ExecutionRunCancelTurnResponse } from '@happier-dev/protocol';

import type { ExecutionRunBackendController, ExecutionRunController } from '@/agent/executionRuns/controllers/types';

import type { ExecutionRunHostRuntimeEvent } from './executionRunHostRuntime';
import type { ExecutionRunState } from './executionRunTypes';
import type { ExecutionRunOccurrenceWitnessReaderV1 } from './runOccurrenceWitness';

type RunCancellationCause = Extract<ExecutionRunHostRuntimeEvent, { kind: 'turn-cancelled' }>['cause'];

export function readRunCancellationCause(
  event: Readonly<{ turnId?: string; cause: RunCancellationCause }>,
  personStopTurnId: string | null | undefined,
): RunCancellationCause {
  return typeof event.turnId === 'string' && personStopTurnId === event.turnId ? 'user'
    : event.cause === 'user' ? 'providerCancelled' : event.cause;
}

export async function cancelCurrentExecutionRunTurn(params: Readonly<{
  runId: string;
  occurrenceId: string;
  turnId: string;
  stoppedByPerson?: boolean;
  onPersonStopRequested?: () => void;
  runs: ReadonlyMap<string, ExecutionRunState>;
  controllers: ReadonlyMap<string, ExecutionRunController>;
  occurrenceReader: ExecutionRunOccurrenceWitnessReaderV1;
}>): Promise<ExecutionRunCancelTurnResponse> {
  const run = params.runs.get(params.runId) ?? null;
  if (!run) {
    return { ok: false, errorCode: 'execution_run_not_found', error: 'Execution run was not found' };
  }
  const controller = params.controllers.get(params.runId) ?? null;
  const occurrence = params.occurrenceReader.readCurrentRunOccurrence(params.runId);
  if (
    run.status !== 'running'
    || !controller
    || controller.kind !== 'backend'
    || !occurrence
    || occurrence.occurrenceId !== params.occurrenceId
  ) {
    return { ok: false, errorCode: 'execution_run_not_current', error: 'Execution run occurrence is no longer current' };
  }
  const { backend, runtimeId, turnEpoch } = controller;
  const cancelActiveTurn = backend.cancelActiveTurn;
  const turnNotActive = { ok: false, errorCode: 'execution_run_turn_not_active', error: 'Execution run turn is no longer active' } as const;
  if (!cancelActiveTurn) {
    const turn = controller.detachedReport?.turn ?? controller.currentInputTurn;
    if ((!controller.turnInFlight && !controller.detachedReport) || turn?.state !== 'active' || turn.turnId !== params.turnId) {
      return turnNotActive;
    }
  }
  if ((!cancelActiveTurn && backend.interaction?.capabilities.cancel !== true) || !runtimeId) {
    return { ok: false, errorCode: 'execution_run_cancel_unsupported', error: 'Execution run turn cancellation is unavailable' };
  }
  let alreadyRequested = false;
  let previous: Pick<ExecutionRunBackendController, 'turnCancelReason' | 'turnCancelEpoch' | 'personStopTurnId'> | undefined;
  const markRequest = () => {
    alreadyRequested = controller.turnCancelReason === 'cancel' && controller.turnCancelEpoch === turnEpoch;
    if (alreadyRequested) return false;
    previous = { turnCancelReason: controller.turnCancelReason, turnCancelEpoch: controller.turnCancelEpoch,
      personStopTurnId: controller.personStopTurnId };
    if (params.stoppedByPerson) {
      controller.personStopTurnId = params.turnId;
      params.onPersonStopRequested?.();
    }
    controller.turnCancelReason = 'cancel';
    controller.turnCancelEpoch = turnEpoch;
    return true;
  };
  try {
    if (cancelActiveTurn) {
      if (!await cancelActiveTurn(runtimeId, params.turnId, markRequest)) return turnNotActive;
    } else if (markRequest()) await backend.cancel(runtimeId);
  } catch (error) {
    if (previous && controller.turnCancelReason === 'cancel' && controller.turnCancelEpoch === turnEpoch) {
      controller.turnCancelReason = previous.turnCancelReason;
      controller.turnCancelEpoch = previous.turnCancelEpoch;
      controller.personStopTurnId = previous.personStopTurnId;
    }
    return {
      ok: false,
      errorCode: 'execution_run_cancel_failed',
      error: error instanceof Error ? error.message : 'Execution run turn cancellation failed',
    };
  }
  return {
    ok: true,
    status: alreadyRequested ? 'already_requested' : 'requested',
    runId: params.runId,
    occurrenceId: params.occurrenceId,
    turnId: params.turnId,
  };
}
