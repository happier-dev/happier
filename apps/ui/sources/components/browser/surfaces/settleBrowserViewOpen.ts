import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { BrowserOpenViewInProgressV1Schema, type BrowserCommandDispatchErrorV1 } from '@happier-dev/protocol/browser/control/v1';
import { observeActionOperation } from '@/sync/domains/actionOperations/observeActionOperationByRequestId';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export function browserViewUnavailable(): ActionExecuteFailure {
    return { ok: false, errorCode: 'runtime_action_disabled', error: 'runtime_action_disabled:browser:browser_view_unavailable' };
}

export function browserViewDispatchFailure(error: BrowserCommandDispatchErrorV1): ActionExecuteFailure {
    return { ok: false, errorCode: error.code, error: error.message, details: { retryable: error.retryable } };
}

/** A provisioned machine may accept Open before it can return the Browser command result. */
export async function settleBrowserViewOpen(result: unknown, input: Readonly<{
    scope: ServerAccountScope;
    machineId: string;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
}>): Promise<unknown> {
    const accepted = BrowserOpenViewInProgressV1Schema.safeParse(result);
    if (!accepted.success) return result;
    let observationErrorCode: string | undefined;
    const operation = await observeActionOperation({ ...input.scope, machineId: input.machineId,
        actionId: 'browser.view.open', operationId: accepted.data.operationId, signal: input.signal,
        onUnavailable: code => { observationErrorCode = code; } });
    if (input.isCurrent?.() === false) return browserViewUnavailable();
    if (!operation && observationErrorCode) {
        return { ok: false, errorCode: observationErrorCode, error: observationErrorCode };
    }
    const terminal = operation && readActionOperationTerminalResultV1(operation);
    if (!terminal) return browserViewUnavailable();
    return terminal.ok ? terminal.result : terminal;
}
