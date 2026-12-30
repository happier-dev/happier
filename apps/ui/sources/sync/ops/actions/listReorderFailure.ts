import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ListReorderOutputV1 } from '@happier-dev/protocol/actions/listReorderAction';
import { TodoReorderError } from '@/sync/domains/todos/todoOps';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';

/** Only canonical owner refusals are definitive after a request may have been issued. */
export function resolveListReorderFailure(error: unknown, dispatched: boolean): ListReorderOutputV1 {
    if (error instanceof TodoReorderError && error.code !== 'todo_reorder_scope_changed') {
        return { status: 'refused', reason: error.code };
    }
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : null;
    if (code === 'not_authenticated' || code === 'pending_reorder_rejected'
        || code === 'session_access_authentication_required' || code === 'session_access_authentication_unavailable') {
        return { status: 'refused', reason: code };
    }
    const refusal = parseActionExecuteFailure(error);
    if (refusal?.effectAttempted === false) return { status: 'refused', reason: refusal.errorCode };
    if (dispatched) return { status: 'unknown', reason: code ?? 'reorder_failed' };
    return { status: 'refused', reason: readServerUnreachableFetchCode(error) ?? code ?? 'reorder_failed' };
}
