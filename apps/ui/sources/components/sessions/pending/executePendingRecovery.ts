import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

export type PendingRecoveryActionId = 'session.pending.retry' | 'session.pending.markHandled' | 'session.pending.dismiss' | 'session.pending.sendAsNew'
    | 'session.pending.withdraw' | 'session.pending.requeue' | 'session.pending.action.set';

/** What a person decides about one waiting message, through the public Action. A declined question answers null. */
export async function executePendingRecovery({ executor, sessionId, scope, actionId, message, fields = {} }: Readonly<{
    executor: Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;
    sessionId: string;
    scope: ServerAccountScope | null;
    actionId: PendingRecoveryActionId;
    message: Pick<PendingMessage, 'id' | 'localId' | 'recipient'>;
    fields?: Readonly<Record<string, unknown>>;
}>): Promise<unknown> {
    if (!scope) throw new Error('action_account_scope_changed');
    const { serverId, accountId } = scope;
    const input = { sessionId, localId: message.localId ?? message.id };
    const result = await executor.execute(actionId, actionId === 'session.pending.retry' ? input : {
        ...input, ...fields, serverId,
        ...(message.recipient ? { targetExecutionRunId: message.recipient.runId } : {}),
    }, { surface: 'ui', authority: 'present_user', defaultSessionId: sessionId, serverId, expectedAccountId: accountId });
    if (!result.ok && !isActionApprovalDeclinedErrorCode(result.errorCode)) {
        throw new Error(resolveActionExecutionFailureMessage(result, result.error) ?? result.error);
    }
    return result.ok ? result.result : null;
}
