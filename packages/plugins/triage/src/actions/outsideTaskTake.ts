import { isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { makeTodoGiveBackTakeKeyV1, selectTodoOutsideTakeV1 } from '@happier-dev/plugin-sdk/protocol';
import type { SessionId } from '@happier-dev/plugin-sdk/sessions';
import { isHostCancellation } from '../hostCancellation.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, isInternalTaskReferenceV1 } from '../internalTasks/identity.js';
import { readInternalTask } from '../internalTasks/source.js';
import { takeInternalTaskForSession } from '../internalTasks/takeForSession.js';

import { readTriageOwnedSession } from '../sessions/ownedSession.js';
import { isRetryableTriageSourceFailureV1 } from '../sourceResourceFailure.js';
import type { TriageEntrySessionDepsV1 } from '../sessions/entrySessionOrchestrator.js';
import type { TriageStartEntrySessionInputV1 } from './entrySessionProtocol.js';
import { reobserveTriageEntryForAction } from './reobserveEntry.js';
import { readTriageBeforeTakeV1, type TriageArchivedOutsideTaskTakeV1, type TriageTaskClaimReceiptV1 } from './taskTakeProtocol.js';

export async function observeTriageOutsideTaskSource(
    input: Pick<TriageStartEntrySessionInputV1, 'entryRef' | 'sourceInstanceId'>,
    context: Parameters<typeof reobserveTriageEntryForAction>[1],
) {
    const observed = input.sourceInstanceId === undefined || isInternalTaskReferenceV1(input.entryRef)
        ? undefined
        : await reobserveTriageEntryForAction({
            v: 1, entryRef: input.entryRef, sourceInstanceId: input.sourceInstanceId,
        }, context, { includeTaskEligibility: true });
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
        return { kind: 'unavailable' as const, retryable, failure };
    }
    if (!observed.taskEligible) {
        return { kind: 'unavailable' as const, retryable: false, failure: { codes: ['task_source_ineligible'] } };
    }
    const { snapshot, locator } = observed.observation.outcome;
    return { kind: 'present' as const, title: snapshot.title, locator };
}

type TaskTakeContext = Parameters<typeof readInternalTask>[1];
type OutsideTakeResult = ReturnType<NonNullable<TriageEntrySessionDepsV1['takeOutsideTask']>>;
type OutsideTaskTake = Pick<TriageStartEntrySessionInputV1, 'entryRef'> & Readonly<{ sessionId: SessionId; title: string }>;

async function takeArchivedOutsideTask(
    input: OutsideTaskTake,
    archivedTake: TriageArchivedOutsideTaskTakeV1,
    takeKey: string,
    context: TaskTakeContext,
): OutsideTakeResult {
    const { entryRef, sessionId } = input;
    const { task, expectedVersion, replaceAttempt } = archivedTake;
    const refused = { status: 'refused', reason: 'task_claimed' } as const;
    const localRef = internalTaskLocalRefV1(task.taskId, task.ownerAccountId);
    if (sessionId === replaceAttempt.sessionId) return refused;
    try {
        const current = await readInternalTask(localRef, context);
        if (current?.status !== 'applied' || current.todo.id !== task.taskId
            || (current.todo.ownerAccountId ?? current.scope.accountId) !== task.ownerAccountId) return refused;
        const selection = selectTodoOutsideTakeV1([{ todo: current.todo, ownerAccountId: task.ownerAccountId }],
            current.scope.accountId, entryRef);
        if (selection.kind !== 'selected' || !selection.loose) return refused;
        const { version, attemptBinding } = current.todo;
        if (attemptBinding?.sessionId === sessionId && attemptBinding.runId === undefined) {
            return takeOrdinaryOutsideTask({ ...input, takeKey, replay: task }, context);
        }
        if (version !== expectedVersion || attemptBinding?.sessionId !== replaceAttempt.sessionId
            || attemptBinding.runId !== replaceAttempt.runId) return refused;
        const oldSession = await readTriageOwnedSession(replaceAttempt.sessionId, context);
        if (typeof oldSession?.archivedAt !== 'number') return refused;
    } catch (error) {
        if (isHostCancellation(error, context.signal)) throw error;
        return refused;
    }
    const result = await takeInternalTaskForSession({ source: INTERNAL_TASK_SOURCE_V1, ...localRef },
        sessionId, archivedTake, takeKey, context);
    if (result.status === 'linked') {
        return result.claimOwnedByCall === true
            ? { status: 'taken', receipt: { ...result.taskClaim, task }, claimOwnedByCall: true }
            : refused;
    }
    if (result.takeRefusal === 'task_version_conflict' || result.takeRefusal === 'task_claimed') return refused;
    if (result.takeRefusal !== undefined) return { status: 'refused', reason: result.takeRefusal };
    const reason = result.failure?.codes[0] ?? 'task_receipt_incomplete';
    return reason === 'action_outcome_unknown' || reason === 'task_receipt_incomplete'
        ? { status: 'uncertain', reason } : { status: 'failed', reason };
}

export async function takeTriageOutsideTaskForSession(
    input: OutsideTaskTake & Readonly<{
        takeKey?: string;
        replay?: TriageTaskClaimReceiptV1['task'];
        archivedTake?: TriageArchivedOutsideTaskTakeV1;
    }>,
    context: TaskTakeContext,
): OutsideTakeResult {
    const { takeKey, archivedTake } = input;
    if (!takeKey) return { status: 'refused', reason: 'invalid_input' };
    return archivedTake === undefined
        ? takeOrdinaryOutsideTask({ ...input, takeKey }, context)
        : takeArchivedOutsideTask(input, archivedTake, takeKey, context);
}

async function takeOrdinaryOutsideTask(
    input: OutsideTaskTake & Readonly<{ takeKey: string; replay?: TriageTaskClaimReceiptV1['task'] }>,
    context: TaskTakeContext,
): OutsideTakeResult {
    const { takeKey, replay } = input;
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

/** Improve can work on a returned result or continue work in the Session that took the Task. */
export async function admitTriageOutsideTaskForImprove(
    input: OutsideTaskTake,
    context: TaskTakeContext & Pick<PluginInvocationContext, 'requestId' | 'invocationId'>,
) {
    const takeKey = context.requestId ?? context.invocationId ?? globalThis.crypto.randomUUID();
    const take = await takeOrdinaryOutsideTask({ ...input, takeKey }, context);
    if (take.status === 'taken') return take;
    if (take.status === 'refused' && take.reason === 'task_review_pending') return;
    if (take.status === 'task_claimed' && await readTriageOwnedSession(take.holder.sessionId, context) !== null) {
        if (take.holder.sessionId === input.sessionId) return;
        return { status: 'held_by_owned_session' as const, take };
    }
    return take;
}
