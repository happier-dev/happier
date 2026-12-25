import type { ActionExecutorContext } from './types.js';
import type { ActionExecuteResult } from '../actionExecutionResult.js';
import { readNonEmptyString, readRecord } from '../../inputs/inputRecords.js';

/**
 * A review Action runs on a Machine when its input asks for a detached target, or when it names no
 * Session while its caller's context already names a Machine (a Machine form). Otherwise it runs in a Session.
 */
export function resolveReviewExecutionPlacementForInput(input: unknown,
  context?: Readonly<{ machineId?: string | null }>): 'machine' | 'session' {
  const record = readRecord(input);
  if (readRecord(record.target).kind === 'detached') return 'machine';
  return record.sessionId === null && readNonEmptyString(context?.machineId) ? 'machine' : 'session';
}

function readAdmittedMachineId(context: ActionExecutorContext): string | undefined {
  return context.externalActionTarget?.kind === 'machine'
    ? readNonEmptyString(context.externalActionTarget.machineId) : readNonEmptyString(context.executionRunTargetMachineId);
}

/**
 * A review Action's draft names its engine target the way it names its placement: a detached draft
 * lists engines on the context's Machine, any other draft on its Session. An Action's own form can name its Session.
 * A form of something else (an automation's inputs) cannot: with no Session and no Machine it still lacks its Machine.
 */
export function reviewActionEngineInventoryInput(input: Readonly<Record<string, unknown>>,
  context: ActionExecutorContext, options: Readonly<{ isActionForm: boolean }>): Readonly<Record<string, unknown>> {
  if (resolveReviewExecutionPlacementForInput(input, { machineId: readAdmittedMachineId(context) }) === 'machine'
    || (!options.isActionForm && input.sessionId === null && !readNonEmptyString(context.defaultSessionId))) {
    return { ...input, sessionId: null };
  }
  const { sessionId, ...rest } = input;
  return typeof sessionId === 'string' ? { ...rest, sessionId } : rest;
}

/** Discovery and the engine picker share one explicit detached target decision. */
export function resolveReviewEngineInventoryTarget(
  input: unknown,
  context: ActionExecutorContext,
  resolveSessionId: (input: unknown, context: ActionExecutorContext) => string | null,
): Extract<ActionExecuteResult, { ok: false }> | Readonly<{
  ok: true; target: Readonly<{ sessionId: string | null; machineId?: string }>;
}> {
  const record = readRecord(input);
  if (record.sessionId !== null) {
    const sessionId = resolveSessionId(input, context);
    return sessionId ? { ok: true, target: { sessionId } }
      : { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
  }
  const admittedMachineId = readAdmittedMachineId(context);
  const machineId = readNonEmptyString(record.machineId) ?? admittedMachineId;
  if (!machineId) return { ok: false, errorCode: 'machine_not_selected', error: 'machine_not_selected' };
  if (admittedMachineId && admittedMachineId !== machineId) {
    return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
  }
  return { ok: true, target: { sessionId: null, machineId } };
}
