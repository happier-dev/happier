import { EXECUTION_RUN_START_ACTION_ID_V1, EXECUTION_RUN_WAIT_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema, type ExecutionRunWaitResult } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionMessageRefV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageRefV1';

import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import { deriveExecutionRunTurnAnswerId } from '@/agent/runtime/bridges/executionRun/executionRunWorkerUpdate';
import type { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';

type ToolActionExecutor = Parameters<typeof createActionToolExecutorBridge>[0]['executor'];
type Turn = Pick<AgentInvocationTurnAdmissionWitness, 'turnId' | 'signal'>;

const messageKey = (ref: SessionMessageRefV1) => JSON.stringify([ref.session.serverId, ref.session.sessionId, ref.messageId]);
const runKey = (runId: string, terminalOccurrenceId: string) => JSON.stringify([runId, terminalOccurrenceId]);

function readWaitedRunKey(
  wait: ExecutionRunWaitResult | undefined, runId: unknown, requireReport: boolean, defaultCondition: boolean,
): string | undefined {
  if (!wait?.ok) return undefined;
  if ('disposition' in wait) {
    if (!defaultCondition || wait.disposition !== 'snapshot' || wait.status !== 'running') return undefined;
    const { run, latestToolResult } = wait.result;
    const inputTurns = run.inputTurns;
    const turn = inputTurns?.last;
    if (run.runId !== runId || run.runClass !== 'long_lived' || run.turnInFlight !== false || run.waitingFor || inputTurns?.current
      || !inputTurns || turn?.state !== 'completed' || !turn.result || turn.result.value === '' || turn.error
      || readRecord(latestToolResult).truncated === true) return undefined;
    return runKey(run.runId, deriveExecutionRunTurnAnswerId(run.runId, inputTurns.occurrenceId, turn.turnId));
  }
  if (wait.status !== 'succeeded') return undefined;
  const { run, terminalOccurrenceId, latestToolResult } = wait.result;
  if (run.runId !== runId || !terminalOccurrenceId) return undefined;
  if (requireReport && (latestToolResult == null || latestToolResult === '' || readRecord(latestToolResult).truncated === true)) return undefined;
  return runKey(run.runId, terminalOccurrenceId);
}

export type ReturnedFollowAnswers = ReturnType<typeof createReturnedFollowAnswers>;

/** Owned by one Session host. Only a successfully settled lead turn can consume a Follow answer. */
export function createReturnedFollowAnswers() {
  const pending = new Map<string, Set<string>>();
  const returned = new Set<string>();
  return {
    wrapActionExecutor(executor: ToolActionExecutor, readTurn: () => Turn | null | undefined, readSignal: () => AbortSignal | undefined = () => undefined): ToolActionExecutor {
      return {
        async execute(...args) {
          const [actionId, input, context] = args;
          const waitsForMessage = actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && readRecord(input).reply === 'wait';
          const waitsForRun = actionId === EXECUTION_RUN_START_ACTION_ID_V1 && readRecord(input).waitForCompletion === true;
          const standaloneWait = actionId === EXECUTION_RUN_WAIT_ACTION_ID_V1;
          const turn = waitsForMessage || waitsForRun || standaloneWait ? readTurn() : null;
          const signal = turn ? readSignal() : undefined;
          const result = await executor.execute(...args);
          if (!turn || !result.ok || turn.signal?.aborted || context.signal?.aborted || signal?.aborted
            || readTurn()?.turnId !== turn.turnId) return result;

          let key: string | undefined;
          if (waitsForMessage) {
            const parsed = SessionMessageSendResultV1Schema.safeParse(result.result);
            if (parsed.success && parsed.data.status === 'replied' && parsed.data.outcome.kind === 'answer'
              && 'messageRef' in parsed.data.outcome) key = messageKey(parsed.data.outcome.messageRef);
          } else if (standaloneWait) {
            const parsed = ExecutionRunWaitResultSchema.safeParse(result.result);
            if (parsed.success) key = readWaitedRunKey(parsed.data, readRecord(input).runId, true, readRecord(input).condition === undefined);
          } else {
            const parsed = ExecutionRunStartResponseSchema.safeParse(result.result);
            if (parsed.success) key = readWaitedRunKey(parsed.data.wait, parsed.data.runId, false, true);
          }
          if (key !== undefined) {
            const keys = pending.get(turn.turnId) ?? new Set<string>();
            keys.add(key);
            pending.set(turn.turnId, keys);
          }
          return result;
        },
      };
    },
    settleTurn(turnId: string, completed: boolean) {
      const keys = pending.get(turnId);
      if (completed && keys) for (const key of keys) returned.add(key);
      pending.delete(turnId);
    },
    hasSessionAnswer: (ref: SessionMessageRefV1) => returned.has(messageKey(ref)),
    hasRunAnswer: (runId: string, terminalOccurrenceId: string) => returned.has(runKey(runId, terminalOccurrenceId)),
  };
}
