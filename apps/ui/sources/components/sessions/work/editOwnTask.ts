import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

const executeAction = createFrontDoorActionExecute();

function describeRefusal(code: string, message?: string): string {
    return code === 'task_lead_changed' || code === 'task_version_conflict' ? t('session.planOutput.saveConflict')
        : resolveActionExecutionErrorMessage({ code, message }, t('errors.operationFailed'));
}

/** Changes fields of one Task as the person who presses, and says in words why it was refused; null when it is done. */
export async function editOwnTask(scope: ServerAccountScope, address: TaskResourceAddressV1, change: Readonly<{ fields: object }> & Readonly<Record<string, unknown>>): Promise<string | null> {
    try {
        const response = await executeAction('tasks.internal.edit', { ownerAccountId: address.ownerAccountId, taskId: address.taskId, ...change },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: scope.serverId, expectedAccountId: scope.accountId });
        if (!response.ok) return describeRefusal(response.errorCode, response.error);
        const result = response.result as Readonly<{ status?: string; reason?: string }>;
        return result.status === 'applied' ? null : describeRefusal(result.reason ?? 'invalid_action_output');
    } catch {
        return t('errors.operationFailed');
    }
}
