import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { readConflictingSessionMessageArrival } from '@/sync/api/session/sessionMessageInvocationApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import type { retainUndeliveredFirstMessage } from './sessionDraftRepository';

type RetainedTaskFirstTurn = NonNullable<Parameters<typeof retainUndeliveredFirstMessage>[0]['taskFirstTurn']>;

/** Read the inline text or retained input at Home under the original first-turn id. */
export async function readTaskFirstTurnArrival(input: Parameters<typeof readConflictingSessionMessageArrival>[0]) {
    try {
        const arrival = await readConflictingSessionMessageArrival({ ...input, includeRetainedInput: true });
        return arrival === 'different' ? 'unknown' : arrival;
    } catch {
        return 'unknown';
    }
}

/** Before sending, finish a Take whose reply was lost under the exact admitted Action request. */
export async function finishRetainedTaskTake(params: Readonly<{
    take: NonNullable<RetainedTaskFirstTurn['take']>;
    scope: ServerAccountScope;
    sessionId: string;
    executor: Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;
    signal?: AbortSignal;
}>) {
    const { take } = params;
    const result = await params.executor.execute('action.invoke', take.binding, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: params.scope.serverId, expectedAccountId: params.scope.accountId,
        defaultSessionId: params.sessionId, defaultSessionMachineId: take.machineId,
        actionRequestId: take.requestId, signal: params.signal, admittedTaskStart: take.admittedTaskStart,
    });
    if (!result.ok) return result;
    return isDeferredApprovalResult(result) ? { ok: false as const, errorCode: 'approval_required', error: 'approval_required' } : null;
}
