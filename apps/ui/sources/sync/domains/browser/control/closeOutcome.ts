import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { isMachineUnreachableFailureCode } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

/**
 * The Machine that owns a managed page never answered its close: it is offline, its Home is unreachable, or the
 * answer was lost. Nothing there can settle the tab, so the person's close holds on this device. A refusal that a
 * reachable Machine gave is an answer and keeps the tab.
 */
export function isBrowserCloseUnanswered(result: ActionExecuteResult): boolean {
    if (result.ok) return false;
    const code = result.errorCode;
    return code === 'target_unavailable' || code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
        || code === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE
        || isMachineUnreachableFailureCode(code) || isActionOutcomeUnknownErrorCodeV1(code);
}
