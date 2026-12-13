import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseClientActionDispatchResult } from '@happier-dev/protocol/actions/clientDispatchV1';
import { emitDesktopWindowActionResult, type DesktopWindowActionResult } from './desktopWindowActionBridge';

/**
 * An Action settlement crosses native IPC whole as `execution`, so the caller receives the producer's typed
 * refusal (cause, recovery operands). The flat summary beside it is the bridge's own reading surface for
 * window-side callers; it is derived here from the same value and never decided separately.
 */
export function emitSettledExecution(
    address: Readonly<{ windowLabel: DesktopWindowActionResult['windowLabel']; requestId: string }>,
    execution: ActionExecuteResult,
): Promise<void> {
    const summary = execution.ok ? { ok: true, result: execution.result }
        : { ok: false, errorCode: execution.errorCode, error: execution.error,
            ...(execution.details === undefined ? {} : { details: execution.details }) };
    return emitDesktopWindowActionResult({ ...address, phase: 'settled', ...summary, execution });
}

/** A settlement without `execution` is a bridge-local refusal (cancelled, ack_timeout, emit failure). */
export function readSettledExecution(actionId: ActionId, result: DesktopWindowActionResult): ActionExecuteResult {
    const execution = result.execution !== undefined ? result.execution
        : result.ok ? { ok: true, result: result.result }
            : { ok: false, errorCode: result.errorCode ?? 'target_unavailable', error: result.error ?? 'target_unavailable' };
    return parseClientActionDispatchResult(actionId, { v: 1, execution })
        ?? { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
}
