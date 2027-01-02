import type { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import type { ExecutionRunStopResponse } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ExecutionRunState } from './executionRunTypes';
import type { ExecutionRunBackendController, ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import type { FinishExecutionRun } from './executionRunFinishRun';
import { cancelExecutionRunController, isExecutionRunControllerCurrent, releaseExecutionRunSessionInput, requestExecutionRunOwnedProcessStop, settleExecutionRunController } from './settleExecutionRunController';
import { readExecutionRunErrorCode } from './errors';
import { projectInterruptedExecutionRun } from './retainedState';
import { logger } from '@/ui/logger';
import { readUnfinishedExecutionRunTurnResult } from './turnResult';
import { endExecutionRunHomeDeliveryWait } from './executionRunTranscriptPublisher';
import { readExecutionRunControllerHostBarrier } from '@/agent/executionRuns/controllers/failureSignal';
import { createExecutionRunOccurrenceWitnessRegistry, projectExecutionRunInputTurn, projectExecutionRunInputTurns } from './runOccurrenceWitness';

type ExecutionRunStopResult = Pick<ExecutionRunStopResponse, 'status' | 'outcome' | 'queuedPersonMessageCount'> & {
  ok: boolean;
  errorCode?: string;
  error?: string;
};

function readStoppedRunResult(run: ExecutionRunState | undefined, outcome?: ExecutionRunStopResponse['outcome']): ExecutionRunStopResult {
  if (!run) return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
  if (run.status === 'running') {
    return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Run changed during Stop' };
  }
  return { ok: true, status: run.status, ...(outcome ? { outcome } : {}) };
}

async function verifyStoppedRunProcesses(result: ExecutionRunStopResult, attempt?: Promise<void>): Promise<ExecutionRunStopResult> {
  try {
    await attempt;
    return result;
  } catch {
    return { ok: false, errorCode: 'execution_run_stop_unavailable', error: 'Run Agent process exit could not be verified' };
  }
}

/**
 * Lets a finished turn publish its answer before its Run ends. A one-task Run ends
 * its wait for Home when it stops, so its queued output can use local acceptance.
 * The outbox sends the answer to Home later.
 */
export async function joinFinishedTurnPublication(controller: ExecutionRunBackendController): Promise<void> {
  endExecutionRunHomeDeliveryWait(controller);
  // The bounded input owner settles its anchors at Stop. Other Runs only join when
  // their confirmation has already arrived.
  if (!controller.boundedInput?.attachment?.endHomeAdmissionWait
    && await Promise.race([controller.pendingInputAcceptance, 'unknown']) === 'unknown') return;
  await readExecutionRunControllerHostBarrier(controller);
}

export async function stopExecutionRun(args: Readonly<{
  runId: string;
  intent?: 'explicit_stop' | 'dispose';
  reportStopRun?: ExecutionRunState;
  runs: Map<string, ExecutionRunState>;
  controllers: Map<string, ExecutionRunController>;
  terminalMarkerWritePromises?: ReadonlyMap<string, Promise<void>>;
  voiceAgentManager: VoiceAgentManager;
  getNowMs: () => number;
  finishRun: FinishExecutionRun;
  onPublicStateUpdated?: (runId: string) => void;
  onSessionInputReleased?: () => void;
  onStopped?: (run: ExecutionRunState) => Promise<void>;
  personStop?: Readonly<{ recordTranscript: (run: ExecutionRunState, turnId: string, finishedAtMs: number) => Promise<void> }>;
}>): Promise<ExecutionRunStopResult> {
  const ctrl = args.controllers.get(args.runId);
  const stopOwnedProcesses = (controller?: ExecutionRunController) => controller
    ? requestExecutionRunOwnedProcessStop({ runId: args.runId, controller, controllers: args.controllers })
    : undefined;
  if (ctrl?.kind === 'backend') {
    endExecutionRunHomeDeliveryWait(ctrl);
    ctrl.boundedInput?.attachment?.endHomeAdmissionWait?.();
  }
  const stopBorrowedTurn = ctrl?.kind === 'backend' ? ctrl.backend?.stopBorrowedTurn : undefined;
  const waitingForHost = args.runs.get(args.runId)?.status === 'running'
    && ctrl?.kind === 'backend' && ctrl.hostWorkPending && !ctrl.turnInFlight && ctrl.lastInputTurn !== undefined;
  if (waitingForHost && !ctrl.finishedAnswer) {
    // Publication of an ended turn, its answer or the reason it failed, still owns the transcript until its host barrier drains.
    await joinFinishedTurnPublication(ctrl).catch(() => undefined);
  }
  if (ctrl?.kind === 'backend' && ctrl.finishedAnswer) {
    ctrl.heldChildJobs?.close();
    await ctrl.finishedAnswer.settled.promise;
  }
  // Finalization can start while the completed input's host work drains.
  const finalization = args.terminalMarkerWritePromises?.get(args.runId);
  if (finalization) await finalization;
  const run = args.runs.get(args.runId);
  if (!run) return readStoppedRunResult(run);
  // A bounded provider can retire after yielding its unwritten report to Stop.
  // Stop still owns that Run if its terminal occurrence is unchanged and no controller took over.
  const retiredReportController = args.reportStopRun !== undefined
    && run.terminalOccurrenceId === args.reportStopRun.terminalOccurrenceId
    && !args.controllers.has(args.runId);
  if (run.status !== 'running' || ((waitingForHost || finalization) && ctrl && !retiredReportController
    && !isExecutionRunControllerCurrent({ runId: args.runId, controller: ctrl, controllers: args.controllers }))) {
    return await verifyStoppedRunProcesses(readStoppedRunResult(run, 'already_finished'),
      args.controllers.get(args.runId) === ctrl ? stopOwnedProcesses(ctrl) : undefined);
  }
  const interrupted = args.intent === 'dispose' ? projectInterruptedExecutionRun(run, args.getNowMs()) : null;
  const terminalTurn = interrupted
    ? { state: 'failed' as const, error: interrupted.error }
    : { state: 'cancelled' as const, ...(args.personStop ? { stoppedByPerson: true as const } : {}) };
  const report = ctrl?.kind === 'backend' ? ctrl.detachedReport : undefined;
  const stoppingTurn = ctrl?.kind === 'backend' ? report?.turn ?? ctrl.currentInputTurn : undefined;
  const finishedAtMs = interrupted?.finishedAtMs ?? args.getNowMs();
  let personStop: Promise<void> | undefined;
  if (ctrl) {
    // Read the exact-input occurrence before cancellation revokes a retained
    // Run's live witness; it labels the terminal turn retained below.
    const occurrenceId = projectExecutionRunInputTurns({
      runId: args.runId,
      retained: run.inputTurns,
      controller: ctrl,
      // The canonical reader is a pure projection over this same controller map.
      reader: createExecutionRunOccurrenceWitnessRegistry(args.controllers).reader,
    })?.occurrenceId;
    cancelExecutionRunController(ctrl);
    if (stopBorrowedTurn && ctrl.kind === 'backend' && !interrupted) {
      try {
        await stopBorrowedTurn(ctrl.runtimeId !== null);
      } catch (error) {
        return {
          ok: false,
          errorCode: 'execution_run_stop_unavailable',
          error: readExecutionRunErrorCode(error) === 'execution_run_stop_unavailable' && error instanceof Error
            ? error.message
            : 'The borrowed reviewer could not be verified as stopped',
        };
      }
    }
    if (args.personStop && run.sessionId !== null
      && ctrl.kind === 'backend' && (ctrl.turnInFlight || run.runClass === 'long_lived')) {
      // An idle Run records Stop against its occurrence so its completed turn keeps its outcome.
      const turnId = (ctrl.turnInFlight ? stoppingTurn?.turnId : undefined) ?? ctrl.controllerOccurrenceId;
      ctrl.personStopTurnId = turnId;
      personStop = args.personStop.recordTranscript(run, turnId, finishedAtMs).catch(error => {
        logger.debug('[ExecutionRuns] person Stop could not be recorded', error);
      });
    }
    if (ctrl.kind === 'backend') ctrl.heldChildJobs?.close();
    if (ctrl.kind === 'backend' && stoppingTurn) {
      ctrl.lastInputTurn = { ...stoppingTurn, ...terminalTurn };
      // Retain the exact interaction binding until controller settlement
      // unregisters its responder and aborts the runtime's pending permissions.
      // Native detached runtimes resolve the durable store through this field.
      ctrl.currentInputTurn = undefined;
      ctrl.detachedReport = undefined;
      report?.published();
      if (occurrenceId) {
        args.runs.set(args.runId, {
          ...run,
          inputTurns: { occurrenceId, last: projectExecutionRunInputTurn(ctrl.lastInputTurn) },
        });
      }
    }
    // Leaf cancellation is a best-effort notification, never a gate on host-owned
    // terminal truth: a plugin/backend cancel or Voice stop that throws or never
    // settles must not block the cancelled terminal publication below, the
    // terminal waiter, or bridge disposal. Cleanup/disposal still settles exactly
    // once through settleExecutionRunController in the finally block.
    if (!stopBorrowedTurn || interrupted) void (async (): Promise<void> => {
      if (ctrl.kind === 'backend') {
        if (ctrl.runtimeId) {
          await ctrl.backend.cancel(ctrl.runtimeId);
        }
        return;
      }
      await args.voiceAgentManager.stop({ voiceAgentId: ctrl.voiceAgentId });
    })().catch(() => {
      // Best effort: synchronous throws and async rejections are absorbed here.
    });
  } else if (run.inputTurns?.current?.state === 'active') {
    // A retained Run can outlive its controller. Settle the saved active input
    // so its Workflow does not keep waiting for a turn that cannot run.
    const { current, ...turns } = run.inputTurns;
    args.runs.set(args.runId, { ...run, inputTurns: {
      ...turns, last: { ...current, ...terminalTurn },
    } });
  }

  if (ctrl && run.intent === 'review' && !interrupted) {
    // The Review round is settled by finishRun. Keep it open until the Agent's
    // process owner verifies exit, and keep the controller available on refusal.
    const exit = await verifyStoppedRunProcesses({ ok: true }, stopOwnedProcesses(ctrl));
    if (!exit.ok) return exit;
    const finalization = args.terminalMarkerWritePromises?.get(args.runId);
    if (finalization) await finalization;
    const current = args.runs.get(args.runId);
    if (current?.status !== 'running') return readStoppedRunResult(current, 'already_finished');
  }

  const output = {
    status: 'cancelled',
    summary: 'Cancelled',
    runId: run.runId,
    callId: run.callId,
    sidechainId: run.sidechainId,
    backendTarget: run.backendTarget,
    intent: run.intent,
    startedAtMs: run.startedAtMs,
    finishedAtMs,
  };

  let processStop: Promise<void> | undefined;
  try {
    if (ctrl?.kind === 'backend') {
      // Output behind a message Home has not confirmed waits on this same barrier.
      await releaseExecutionRunSessionInput(ctrl);
      args.onSessionInputReleased?.();
      const pendingWorkflowFacts = readExecutionRunControllerHostBarrier(ctrl);
      // What an ended turn could not store is told where it failed. The Run ends all the same.
      if (pendingWorkflowFacts) await pendingWorkflowFacts.catch(() => undefined);
      if (stoppingTurn && ctrl.lastInputTurn?.turnId === stoppingTurn.turnId) {
        ctrl.lastInputTurn = { ...ctrl.lastInputTurn, ...readUnfinishedExecutionRunTurnResult(report?.output.read() ?? ctrl.buffer) };
        const stopped = args.runs.get(args.runId);
        if (stopped?.inputTurns) {
          args.runs.set(args.runId, { ...stopped, inputTurns: {
            ...stopped.inputTurns, last: projectExecutionRunInputTurn(ctrl.lastInputTurn),
          } });
        }
      }
      try {
        await ctrl.streamWriter?.flushAll({ reason: 'abort', interruptedReason: 'cancel' });
      } catch (error) {
        logger.debug('[ExecutionRuns] stopped Run stream could not be flushed', error);
      }
    }
    // The marker is in local transcript custody before the controller retires. Home delivery can follow later.
    await personStop;
    if (interrupted) {
      const { latestToolResult, ...next } = interrupted;
      await args.finishRun(args.runId, next, { output: latestToolResult, isError: true });
    } else {
      await args.finishRun(args.runId, { status: 'cancelled', summary: 'Cancelled', finishedAtMs }, { output });
    }
  } finally {
    if (ctrl) {
      const settlement = settleExecutionRunController({
        runId: args.runId,
        controller: ctrl,
        controllers: args.controllers,
      });
      processStop = stopOwnedProcesses(ctrl);
      await settlement;
      args.onPublicStateUpdated?.(args.runId);
    }
  }
  const result = readStoppedRunResult(args.runs.get(args.runId));
  if (result.status === 'cancelled') await args.onStopped?.(run);
  return await verifyStoppedRunProcesses(result, processStop);
}
