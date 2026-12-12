import type { ExecutionRunCancelTurnResponse } from '@happier-dev/protocol';

import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';

import type { ExecutionRunState } from './executionRunTypes';
import type { ExecutionRunOccurrenceWitnessReaderV1 } from './runOccurrenceWitness';

export async function cancelCurrentExecutionRunTurn(params: Readonly<{
  runId: string;
  occurrenceId: string;
  turnId: string;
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
  const turn = controller.currentInputTurn;
  const turnNotActive = { ok: false, errorCode: 'execution_run_turn_not_active', error: 'Execution run turn is no longer active' } as const;
  if (!controller.turnInFlight || !turn || turn.state !== 'active' || turn.turnId !== params.turnId) {
    return turnNotActive;
  }
  const { backend, runtimeId, turnEpoch } = controller;
  const cancelActiveTurn = backend.cancelActiveTurn;
  if ((!cancelActiveTurn && backend.interaction?.capabilities.cancel !== true) || !runtimeId) {
    return { ok: false, errorCode: 'execution_run_cancel_unsupported', error: 'Execution run turn cancellation is unavailable' };
  }
  if (controller.turnCancelReason === 'cancel' && controller.turnCancelEpoch === controller.turnEpoch) {
    return {
      ok: true,
      status: 'already_requested',
      runId: params.runId,
      occurrenceId: params.occurrenceId,
      turnId: params.turnId,
    };
  }
  controller.turnCancelReason = 'cancel';
  controller.turnCancelEpoch = turnEpoch;
  const clearRequest = () => {
    if (controller.turnCancelReason === 'cancel' && controller.turnCancelEpoch === turnEpoch) {
      controller.turnCancelReason = null;
      controller.turnCancelEpoch = null;
    }
  };
  try {
    if (cancelActiveTurn) {
      if (!await cancelActiveTurn(runtimeId, turn.inputIds)) {
        clearRequest();
        return turnNotActive;
      }
    } else await backend.cancel(runtimeId);
  } catch (error) {
    clearRequest();
    return {
      ok: false,
      errorCode: 'execution_run_cancel_failed',
      error: error instanceof Error ? error.message : 'Execution run turn cancellation failed',
    };
  }
  return {
    ok: true,
    status: 'requested',
    runId: params.runId,
    occurrenceId: params.occurrenceId,
    turnId: params.turnId,
  };
}
