import type { ExecutionRunInputTurnV1, ExecutionRunTurnResultV1 } from '@happier-dev/protocol';
import { decodeExecutionRunProfileResult, type ExecutionRunProfileResultContract } from '@happier-dev/protocol/execution/runs/resultContract';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { describeInvalidProfileResult } from '@/agent/executionRuns/profiles/shared/invalidResultOutput';
import { redactExecutionRunResultValue } from '@/agent/executionRuns/profiles/shared/redactExecutionRunResultValue';

import { projectExecutionRunError } from './errors';

/** An answer in the form its contract names. A decision with a reason stays the strict JSON it was given in. */
export function buildExecutionRunTurnResult(
  contract: ExecutionRunProfileResultContract | undefined,
  value: JsonValue | string,
): ExecutionRunTurnResultV1 {
  if (contract?.kind === 'json') return { kind: 'json', value };
  return { kind: contract?.kind ?? 'text', value: typeof value === 'string' ? value : JSON.stringify(value) };
}

/** What one turn answered, or why its answer is not in the form that was asked for. */
export function readExecutionRunTurnResult(
  rawText: string,
  contract: ExecutionRunProfileResultContract | undefined,
): Pick<ExecutionRunInputTurnV1, 'result' | 'error'> {
  // Decode the exact Agent text first, then mask the decoded result's Agent-authored strings
  // while the registered secrets are live. The profile does the same for what it publishes.
  const decoded = decodeExecutionRunProfileResult(rawText, contract);
  return decoded.ok
    ? { result: buildExecutionRunTurnResult(contract, redactExecutionRunResultValue(decoded.value, contract)) }
    : { error: projectExecutionRunError(describeInvalidProfileResult(decoded)) };
}

/** An interrupted turn retains prose under its existing failed or cancelled state. */
export function readUnfinishedExecutionRunTurnResult(rawText: string | undefined): Pick<ExecutionRunInputTurnV1, 'result'> {
  const text = rawText?.trim();
  const result = text ? readExecutionRunTurnResult(text, undefined).result : undefined;
  return result ? { result } : {};
}
