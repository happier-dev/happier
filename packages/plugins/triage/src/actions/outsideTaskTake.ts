import { isPluginError } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { makeTodoGiveBackTakeKeyV1 } from '@happier-dev/plugin-sdk/protocol';
import { isInternalTaskReferenceV1 } from '../internalTasks/identity.js';

import { isRetryableTriageSourceFailureV1 } from '../sourceResourceFailure.js';
import type { TriageEntrySessionDepsV1 } from '../sessions/entrySessionOrchestrator.js';
import type { TriageDataActionContext } from './dataContext.js';
import type { TriageStartEntrySessionInputV1 } from './entrySessionProtocol.js';
import { createTriageReobserveEntryActionHandler } from './reobserveEntry.js';
import { readTriageBeforeTakeV1, type TriageTaskClaimReceiptV1 } from './taskTakeProtocol.js';

export async function checkTriageOutsideTaskSource(
    input: Pick<TriageStartEntrySessionInputV1, 'entryRef' | 'sourceInstanceId'>,
    context: Parameters<ReturnType<typeof createTriageReobserveEntryActionHandler>>[1],
) {
    const observed = input.sourceInstanceId === undefined || isInternalTaskReferenceV1(input.entryRef)
        ? undefined
        : await createTriageReobserveEntryActionHandler()({
            v: 1, entryRef: input.entryRef, sourceInstanceId: input.sourceInstanceId,
        }, context);
    // A corpus link can hold a submitted reference even if the tracker refused the read.
    // Confirm source access before creating a Session or looking up any matching Tasks.
    if (observed?.kind !== 'observed' || observed.observation.outcome.kind !== 'present') {
        const sourceFailure = observed?.kind === 'unavailable' ? observed.failure
            : observed?.kind === 'observed' && observed.observation.outcome.kind === 'unresolved'
                ? observed.observation.outcome.failure : undefined;
        const retryable = sourceFailure !== undefined && isRetryableTriageSourceFailureV1(sourceFailure);
        const failure = sourceFailure === undefined
            ? observed?.kind === 'present_content_withheld' ? { codes: [observed.reason] } : undefined
            : { codes: [sourceFailure.code], source: sourceFailure,
                ...(sourceFailure.requestId === undefined ? {} : { requestId: sourceFailure.requestId }) };
        return { retryable, failure };
    }
    return null;
}

export async function takeTriageOutsideTaskForSession(
    input: Pick<TriageStartEntrySessionInputV1, 'entryRef'> & Readonly<{
        sessionId: string;
        title: string;
        takeKey?: string;
        replay?: TriageTaskClaimReceiptV1['task'];
    }>,
    context: Pick<TriageDataActionContext, 'signal'> & Readonly<{
        services: Pick<TriageDataActionContext['services'], 'actions'>;
    }>,
): ReturnType<NonNullable<TriageEntrySessionDepsV1['takeOutsideTask']>> {
    const { takeKey, replay } = input;
    if (!takeKey) return { status: 'refused', reason: 'invalid_input' };
    const attempt = { sessionId: input.sessionId };
    const request = context.services.actions.execute('tasks.internal.create', {
        fields: { title: input.title, about: input.entryRef },
        claim: { kind: 'take', attemptBinding: attempt, takeKey: makeTodoGiveBackTakeKeyV1(takeKey), ...(replay === undefined ? {} : { replay }) },
    }, context.signal === undefined ? {} : { signal: context.signal });
    let answer: Awaited<typeof request>;
    try {
        answer = await request;
    } catch (error: unknown) {
        if (!isPluginError(error)) throw error;
        if (error.data.effectAttempted !== false) return { status: 'uncertain', reason: error.code };
        if (error.retryable) return { status: 'failed', reason: error.code };
        const { message } = error.data;
        return { status: 'refused', reason: error.code, ...(message === undefined ? {} : { message }) };
    }
    if (isPluginActionApprovalRequestCreated(answer)) {
        return { status: 'refused', reason: 'approvalRequired' } as const;
    }
    if (answer.status === 'plan_applied') return { status: 'uncertain', reason: 'task_receipt_incomplete' } as const;
    if (answer.status === 'task_claimed' || answer.status === 'task_choices' || answer.status === 'unavailable') return answer;
    if (answer.status !== 'applied') return { status: answer.status, reason: answer.reason,
        ...('task' in answer ? { task: answer.task } : {}) };
    if (answer.todo.version === undefined) return { status: 'uncertain', reason: 'task_receipt_incomplete' } as const;
    return { status: 'taken', receipt: { attempt, version: answer.todo.version,
        task: { ownerAccountId: answer.todo.ownerAccountId ?? answer.scope.accountId, taskId: answer.todo.id },
        ...('claimOwnedByCall' in answer && answer.claimOwnedByCall === true ? readTriageBeforeTakeV1(answer) : {}) },
        ...('claimOwnedByCall' in answer && answer.claimOwnedByCall === true ? { claimOwnedByCall: true } : {}) } as const;
}
