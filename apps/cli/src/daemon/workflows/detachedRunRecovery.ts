import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunGetResponseSchema, ExecutionRunStopResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { isExecutionRunRecordAbsent, readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { WorkflowInvocationRecoveryObservation } from './recovery';
import { observeWorkflowDetachedExecutionRunInput, resolveWorkflowDetachedExecutionRunInputTurn, stopWorkflowPendingExecutionRunInput } from './stepExecution';
import { createWorkflowObservationClock } from './workflowDeadline';

export type RestoreWorkflowRunWait = (
  input: Omit<Parameters<ExecutionRunHostBridge['restoreWorkflowRunWait']>[0], 'accountId'>,
) => ReturnType<ExecutionRunHostBridge['restoreWorkflowRunWait']>;

type RunActionExecutor = Readonly<{
  execute: (
    actionId: 'execution.run.get' | 'execution.run.stop',
    request: Readonly<{ sessionId: null; runId: string; includeStructured?: false }>,
    context: Readonly<{ surface: 'agent'; authority: 'account_automation'; executionRunTargetMachineId: string; signal?: AbortSignal }>,
  ) => Promise<Readonly<{ ok: true; result: unknown }> | Pick<ActionExecuteFailure, 'ok' | 'errorCode' | 'requestId' | 'failureCause'>>;
}>;

/**
 * How a step ends when this computer has no record of its Run any more, or null while that isn't known. A Run's record is written before
 * its start is confirmed and removed only some time after its end, so without one nothing of it can still work. "Not
 * found" alone doesn't say that: a Run of another process, and a record that can't be opened, are answered the same.
 * Where nobody stopped it, the step must also say that its Run was started on this computer (`startedOnMachineId`).
 */
export async function readForgottenRunEnd(runId: string, errorCode: string | undefined,
  input: Readonly<{ terminalParent: boolean; cancellationRequested: boolean; observationOnly?: boolean }>,
  place: Readonly<{ machineId: string; startedOnMachineId: string | undefined }>): Promise<Extract<WorkflowInvocationRecoveryObservation, { kind: 'stopped' | 'cancelled' }> | null> {
  if (input.observationOnly || errorCode !== 'execution_run_not_found') return null;
  if (!input.terminalParent && !input.cancellationRequested) {
    return place.startedOnMachineId === place.machineId && await isExecutionRunRecordAbsent(runId)
      ? { kind: 'stopped', code: 'execution_run_input_not_observed', unrequested: true } : null;
  }
  if (await readRetainedExecutionRunRecord(runId).catch(() => undefined) !== null) return null;
  return { kind: input.terminalParent ? 'stopped' : 'cancelled', code: 'execution_run_input_not_observed' };
}

/** Observe and retire exact detached-input custody through its existing Run owner. */
export async function observeWorkflowDetachedRunRecovery(params: Readonly<{
  machineId: string;
  actionExecutor: RunActionExecutor;
  nativeActionRuns?: Readonly<{
    get: (runId: string, signal?: AbortSignal) => Promise<unknown>;
    stop: (runId: string, signal?: AbortSignal) => Promise<unknown>;
  }>;
  observeRun?: typeof observeWorkflowDetachedExecutionRunInput;
  restoreWorkflowRunWait?: RestoreWorkflowRunWait;
  now?: () => number;
}>, input: Readonly<{
  execution: Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'detached_run' }>;
  /** The computer the step's own record names. */
  startedOnMachineId?: string;
  workflowRunId?: string;
  observationDeadline?: WorkflowProgressEnvelopeV1['observationDeadline'];
  terminalParent: boolean;
  cancellationRequested: boolean;
  observationOnly?: boolean;
  signal?: AbortSignal;
}>): Promise<WorkflowInvocationRecoveryObservation> {
  const { execution } = input;
  const observeRun = params.observeRun ?? observeWorkflowDetachedExecutionRunInput;
  const execute: RunActionExecutor['execute'] = async (actionId, request, context) => {
    if (!params.nativeActionRuns) return await params.actionExecutor.execute(actionId, request, context);
    // Installed recovery already has exact Run custody. Reuse the same native
    // port as Action completion rather than attempting a fresh Home admission.
    const result = actionId === 'execution.run.get'
      ? await params.nativeActionRuns.get(request.runId, context.signal)
      : await params.nativeActionRuns.stop(request.runId, context.signal);
    return parseActionExecuteFailure(result) ?? {
      ok: true,
      result: actionId === 'execution.run.stop' ? ExecutionRunStopResponseSchema.parse(result) : result,
    };
  };
  let actionFailure: string | null = null;
  let retainedRun: ReturnType<typeof ExecutionRunGetResponseSchema.parse>['run'] | undefined;
  const stoppedCustody = () => {
    const activeCurrent = retainedRun?.inputTurns?.current;
    const staleExactActive = activeCurrent?.state === 'active' && activeCurrent.inputIds.includes(execution.localInputId);
    const exactTurn = retainedRun && resolveWorkflowDetachedExecutionRunInputTurn(retainedRun, execution.runId, execution.localInputId);
    if (!input.terminalParent || input.observationOnly || !retainedRun
      || (retainedRun.status !== 'failed' && retainedRun.status !== 'succeeded' && retainedRun.status !== 'cancelled')
      || (activeCurrent?.state === 'active' && !staleExactActive)
      || (exactTurn && !staleExactActive)) return null;
    // Inactivity does not prove this historical input's outcome. Never copy a
    // different turn's result or failure into its invocation row. A terminal
    // Run's retained active witness is stale: no input can remain executing.
    return { kind: 'stopped' as const, code: 'execution_run_input_not_observed' };
  };
  const actionContext = {
    surface: 'agent' as const,
    authority: 'account_automation' as const,
    executionRunTargetMachineId: params.machineId,
    ...(input.signal ? { signal: input.signal } : {}),
  };
  const refused = async (errorCode: string): Promise<WorkflowInvocationRecoveryObservation> =>
    await readForgottenRunEnd(execution.runId, errorCode, input,
      { machineId: params.machineId, startedOnMachineId: input.startedOnMachineId }) ?? { kind: 'unresolved', code: errorCode };
  let observed: Awaited<ReturnType<typeof observeRun>>;
  try {
    observed = await observeRun({
      runId: execution.runId,
      localInputId: execution.localInputId,
      get: async request => {
        const result = await execute('execution.run.get', { sessionId: null, ...request }, actionContext);
        if (!result.ok) {
          actionFailure = result.errorCode;
          return null;
        }
        const parsed = ExecutionRunGetResponseAnswerSchema.safeParse(result.result);
        retainedRun = parsed.success && parsed.data.run.runId === execution.runId ? parsed.data.run : undefined;
        return result.result;
      },
    });
  } catch {
    return await refused(actionFailure ?? 'execution_run_result_read_failed');
  }
  if (actionFailure) return await refused(actionFailure);
  if (observed.kind === 'outcome_uncertain' && observed.code === 'execution_run_input_not_observed') {
    return stoppedCustody() ?? observed;
  }
  if (observed.kind === 'pending') {
    const stopped = stoppedCustody();
    if (stopped) return stopped;
  }
  if (observed.kind !== 'pending') return observed;
  let retainedDeadline = input.observationDeadline;
  const expired = () => retainedDeadline?.kind === 'at' && (params.now ?? Date.now)() >= Date.parse(retainedDeadline.expiresAt);
  const { signal: _signal, ...stopContext } = actionContext;
  const stop = async () => await stopWorkflowPendingExecutionRunInput({
    runId: execution.runId,
    localInputId: execution.localInputId,
    stop: async () => {
      try {
        return await execute('execution.run.stop', { sessionId: null, runId: execution.runId }, stopContext);
      } catch {
        return { ok: false, errorCode: 'execution_run_stop_unavailable' };
      }
    },
    get: async request => {
      retainedRun = undefined;
      const result = await execute('execution.run.get', { sessionId: null, ...request }, stopContext);
      if (result.ok) {
        const parsed = ExecutionRunGetResponseAnswerSchema.safeParse(result.result);
        retainedRun = parsed.success && parsed.data.run.runId === execution.runId ? parsed.data.run : undefined;
      }
      return result;
    },
    observe: observeRun,
  });
  const settleTimeout = async (): Promise<WorkflowInvocationRecoveryObservation> => {
    const stopped = await stop();
    return stopped.kind === 'cancelled' ? { kind: 'failed', code: 'workflow_step_timeout' } : stopped;
  };
  if (input.observationOnly) return { kind: 'unresolved', code: 'execution_run_input_pending' };
  if (input.terminalParent || input.cancellationRequested) {
    const stopped = await stop();
    return stopped.kind === 'unresolved' ? stoppedCustody() ?? stopped : stopped;
  }
  if (expired()) return await settleTimeout();
  if (retainedRun?.usageLimitRecovery && input.workflowRunId && params.restoreWorkflowRunWait) {
    const wait = await params.restoreWorkflowRunWait({
      runId: execution.runId, workflowRunId: input.workflowRunId, localInputId: execution.localInputId,
      canSend: () => !expired(),
    });
    if (wait) return {
      kind: 'unresolved', code: 'execution_run_input_pending',
      waitForCompletion: async progress => {
        const { signal } = input;
        const deadline = retainedDeadline ? createWorkflowObservationClock(retainedDeadline) : undefined;
        const waitSignal = deadline ? (signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal) : signal;
        try {
          await wait(waitSignal, deadline && (async waiting => {
            const observationDeadline = deadline.observeAttention(waiting);
            if (!observationDeadline) return;
            await progress?.onWorkingDeadline?.(observationDeadline);
            retainedDeadline = observationDeadline;
          }));
        } catch (error) {
          if (!signal?.aborted && deadline?.expired()) return await settleTimeout();
          throw error;
        } finally {
          deadline?.dispose();
        }
        if (expired()) return await settleTimeout();
        return await observeWorkflowDetachedRunRecovery(params, { ...input, observationDeadline: retainedDeadline, signal });
      },
    };
  }
  return { kind: 'unresolved', code: 'execution_run_input_pending' };
}
