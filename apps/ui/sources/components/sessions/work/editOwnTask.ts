import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { INTERNAL_TASK_EDIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskTransitionOutputAnswerSchema, type InternalTaskActionOutput } from '@happier-dev/protocol/actions/internalTaskActions';
import { ListReorderOutputV1Schema } from '@happier-dev/protocol/actions/listReorderAction';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import type { TodoStateV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

const executeAction = createFrontDoorActionExecute();

type RefusalReason = Readonly<{ details?: unknown; failureCause?: unknown }>;

/** Why a Task was not changed, in the words every change from Work uses. */
export function describeTaskRefusal(code: string, message?: string, reason?: RefusalReason): string {
    return code === 'task_lead_changed' || code === 'task_version_conflict' ? t('session.planOutput.saveConflict')
        // The Home failed while it answered for this Task. A send that reads a Task words the same code by what it was reading.
        : code === 'task_storage_unavailable' ? t('errors.serverError')
        : resolveActionExecutionErrorMessage({ code, message, details: reason?.details, failureCause: reason?.failureCause }, t('errors.operationFailed'));
}

type TaskEditOutcome = Extract<InternalTaskActionOutput, { status: 'applied' }>;
type TaskEditReceipt = Readonly<{ error: null; /** Set when this edit cleared a hold: the lead the Task has now. */
    clearance?: Readonly<{ leadSessionId: string | undefined }> }> | Readonly<{ error: string }>;

/** Changes fields as the person who presses and returns the Action's hold receipt or the refusal in words. */
export async function editOwnTask(scope: ServerAccountScope, address: TaskResourceAddressV1, change: Readonly<{ fields: object }> & Readonly<Record<string, unknown>>): Promise<TaskEditReceipt> {
    try {
        const response = await executeAction(INTERNAL_TASK_EDIT_ACTION_ID_V1, { ownerAccountId: address.ownerAccountId, taskId: address.taskId, ...change },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: scope.serverId, expectedAccountId: scope.accountId });
        if (!response.ok) return { error: describeTaskRefusal(response.errorCode, response.error) };
        const result = response.result as TaskEditOutcome | Readonly<{ status?: string; reason?: string }>;
        return result.status === 'applied'
            ? { error: null, ...('clearedHold' in result && result.clearedHold ? { clearance: { leadSessionId: result.todo.savedLeadSessionId } } : {}) }
            : { error: describeTaskRefusal('reason' in result ? result.reason ?? 'invalid_action_output' : 'invalid_action_output') };
    } catch {
        return { error: t('errors.operationFailed') };
    }
}

/** The same for one of several pieces, where each says its own. */
export function describePieceRefusal(code: string, message?: string, reason?: RefusalReason): string {
    return code === 'task_version_conflict' || code === 'task_handoff_mismatch' ? t('stepIn.pieces.changed') : describeTaskRefusal(code, message, reason);
}

/** Why one of several accepted returns was not taken, or null once it was. */
export function describeReturnAcceptance(result: ActionExecuteResult): string | null {
    if (!result.ok) return describePieceRefusal(result.errorCode, result.error, result);
    const answer = result.result as Readonly<{ status?: string; reason?: string }>;
    return answer.status === 'applied' ? null
        : describePieceRefusal(answer.reason ?? (answer.status === 'unavailable' ? 'task_storage_unavailable' : 'invalid_action_output'));
}

/** Puts one of the person's own Tasks before every other in their order, which is the order ready Tasks are handed out in. */
export async function putOwnTaskFirst(scope: ServerAccountScope, address: TaskResourceAddressV1): Promise<string | null> {
    try {
        const response = await executeAction('tasks.internal.reorder', { scope: { serverId: scope.serverId, accountId: scope.accountId },
            sourceId: address.taskId, position: { anchorId: null, placement: 'before' } },
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: scope.serverId, expectedAccountId: scope.accountId });
        if (!response.ok) return describePieceRefusal(response.errorCode, response.error);
        const result = ListReorderOutputV1Schema.safeParse(response.result).data;
        if (result?.status === 'applied') return null;
        return result?.status === 'refused' && (result.reason === 'todo_reorder_stale' || result.reason === 'todo_reorder_conflict') ? t('stepIn.pieces.changed')
            : describePieceRefusal(result && 'reason' in result ? result.reason : 'invalid_action_output');
    } catch {
        return t('errors.operationFailed');
    }
}

/** Puts one Task into another state at the version the person saw. The answer names the version that change made. */
export async function moveOwnTask(
    scope: ServerAccountScope, address: TaskResourceAddressV1, change: Readonly<{ state: TodoStateV1; expectedVersion: number }>,
): Promise<Readonly<{ version: number }> | Readonly<{ problem: string }>> {
    try {
        const response = await executeAction('tasks.internal.transition', { ownerAccountId: address.ownerAccountId, taskId: address.taskId, ...change },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: scope.serverId, expectedAccountId: scope.accountId });
        if (!response.ok) return { problem: describePieceRefusal(response.errorCode, response.error) };
        const result = InternalTaskTransitionOutputAnswerSchema.safeParse(response.result).data;
        return result?.status === 'applied' && result.todo.version !== undefined ? { version: result.todo.version }
            : { problem: describePieceRefusal(result && 'reason' in result ? result.reason : 'invalid_action_output') };
    } catch {
        return { problem: t('errors.operationFailed') };
    }
}
