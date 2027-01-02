import { describeTaskActionRefusal } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    admitSelectedTaskStartsV1,
    InternalTaskReadOutputSchema,
    InternalTaskListOutputSchema,
    InternalTaskTransitionOutputSchema,
    type InternalTaskPlanCreateInputSchema,
    type InternalTaskScope,
} from '@happier-dev/protocol/actions/internalTaskActions';
import {
    isTodoBlockerFinishedV1, makeTodoGiveBackTakeKeyV1, readTodoClaimedSessionIdV1, readTodoResponsibleAccountIdV1,
    resolveTodoStateV1, type TodoBeforeTakeV1ProtocolSchema,
} from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { log } from '@/log';
import { t } from '@/text';

import type { SavedPlanStepAssignment } from './planStepAssignments';

type BoundTaskVersion = Readonly<{
    taskId: string;
    scope: InternalTaskScope;
    expectedVersion: number;
    beforeTake?: ReturnType<typeof TodoBeforeTakeV1ProtocolSchema.parse>;
}>;
type ExecuteTask = (action: 'tasks.internal.read' | 'tasks.internal.list' | 'tasks.internal.transition', input: unknown) => Promise<unknown>;

/** Why the plan's Tasks weren't taken, in the words the card shows. Nothing was started. */
export function taskFailure(code: string) {
    const words = code === 'task_claimed' ? t('session.planOutput.taskTaken')
        : code === 'task_version_conflict' || code === 'task_claim_lost' ? t('session.planOutput.saveConflict')
        : describeTaskActionRefusal(code) ?? t('session.planOutput.tasksUnavailable');
    return Object.assign(new Error(words), { code });
}

async function readTask(executeValue: ExecuteTask, taskId: string) {
    const reply = InternalTaskReadOutputSchema.parse(await executeValue('tasks.internal.read', { taskId }));
    if (reply.status === 'applied') return reply;
    throw taskFailure('reason' in reply ? reply.reason : 'task_read_unavailable');
}

async function releasePlanTakes(execute: ExecuteTask, takes: readonly BoundTaskVersion[], sessionId: string, releasedState?: 'backlog') {
    for (const { beforeTake, ...take } of takes) {
        try {
            const restore = beforeTake && releasedState ? { ...beforeTake, state: releasedState } : beforeTake;
            const reply = InternalTaskTransitionOutputSchema.parse(await execute('tasks.internal.transition', {
                ...take, state: 'unstarted',
                claim: { kind: 'release', attemptBinding: { sessionId }, ...(restore === undefined ? {} : { beforeTake: restore }) },
            }));
            if (reply.status !== 'applied') throw taskFailure('reason' in reply ? reply.reason : 'unavailable');
        } catch (error) {
            log.log(`[PlanStart] Task release failed: ${readActionErrorCodeV1(error) ?? 'unknown'}`);
        }
    }
}

export type PlanStartTask = Extract<ReturnType<typeof InternalTaskListOutputSchema.parse>, { status: 'ok' }>['todos'][number];

export function isPlanStepSettled(todo: PlanStartTask): boolean {
    const state = resolveTodoStateV1(todo);
    return isTodoBlockerFinishedV1(state) || state === 'ready_for_review';
}

export function readOtherPlanStepClaim(todo: PlanStartTask, leadSessionId: string): string | undefined {
    const holder = readTodoClaimedSessionIdV1(todo);
    return holder === leadSessionId ? undefined : holder;
}

function readSavedPlanStepAssignment(todo: PlanStartTask, leadSessionId: string, scope: InternalTaskScope, responsible: string | undefined): SavedPlanStepAssignment | undefined {
    const claimedBy = readTodoClaimedSessionIdV1(todo);
    if (claimedBy) return claimedBy === leadSessionId ? undefined : { kind: 'session', sessionId: claimedBy };
    if (todo.ask && todo.ask.answer === undefined) return { kind: 'asked', accountId: todo.ask.to };
    if (todo.lastReturned && isPlanStepSettled(todo)) {
        const sessionId = todo.lastReturned.by.sessionId;
        return sessionId === leadSessionId ? undefined : { kind: 'returned', sessionId };
    }
    if (responsible) return { kind: 'person', accountId: responsible };
    if (todo.assignee?.kind === 'session') {
        return todo.assignee.sessionId === leadSessionId ? undefined : { kind: 'session', sessionId: todo.assignee.sessionId };
    }
    if (todo.assignee?.kind === 'bot' && !isPlanStepSettled(todo)) {
        return { kind: 'bot', sessionId: todo.assignee.botId };
    }
    const linked = Object.values(todo.linkedSessions ?? {}).flatMap(({ session }) =>
        session && session.accountId === scope.accountId && session.sessionId !== leadSessionId
            && areServerProfileIdentifiersEquivalent(session.serverId, scope.serverId) ? [session.sessionId] : []);
    if (linked.length === 1 && linked[0]) return { kind: 'session', sessionId: linked[0] };
    return undefined;
}

export async function readPlanStartTasks(execute: ExecuteTask, taskIds: readonly string[], observeScope?: InternalTaskScope, leadSessionId?: string) {
    const selection = taskIds.map(taskId => ({ taskId }));
    const admission = observeScope
        ? InternalTaskListOutputSchema.parse(await execute('tasks.internal.list', {
            selection: { kind: 'ids', tasks: selection.map(task => ({ ...task, ownerAccountId: observeScope.accountId })) },
        }))
        : await admitSelectedTaskStartsV1(execute, selection);
    if (admission.status !== 'ok') throw taskFailure('reason' in admission ? admission.reason : 'task_read_unavailable');
    const byId = new Map(admission.todos.filter(todo => (todo.ownerAccountId ?? admission.scope.accountId) === admission.scope.accountId)
        .map(todo => [todo.id, todo]));
    const selected = taskIds.map(taskId => {
        const todo = byId.get(taskId);
        if (!todo) throw taskFailure('task_read_unavailable');
        return todo;
    });
    const outside = new Set<string>();
    const assignments = new Map<string, SavedPlanStepAssignment>();
    for (const todo of selected) {
        const responsible = readTodoResponsibleAccountIdV1(todo);
        if (leadSessionId) {
            const assignment = readSavedPlanStepAssignment(todo, leadSessionId, admission.scope, responsible);
            if (assignment) assignments.set(todo.id, assignment);
        }
        if (responsible !== undefined || (todo.ask && todo.ask.to !== admission.scope.accountId && todo.ask.answer === undefined)) {
            outside.add(todo.id);
        }
    }
    return { scope: admission.scope, selected, outside, assignments };
}

type PlanSource = ReturnType<typeof InternalTaskPlanCreateInputSchema.parse>['plan']['source'];

/** Take the work before sending Start. A pre-send refusal only unwinds Takes made by this press. */
export async function takePlanTasks(
    execute: ExecuteTask,
    sessionId: string,
    source: PlanSource,
    ownsSession: boolean,
    taskIds: readonly string[],
    markTakeUnconfirmed: (check: () => Promise<boolean>) => void,
    route: (rows: readonly PlanStartTask[], outside: ReadonlySet<string>) => Promise<ReadonlySet<string> | undefined>,
): Promise<{ release?: () => Promise<void>; releaseAcquired?: () => Promise<void> } | null> {
    if (!taskIds.length) {
        await route([], new Set());
        return {};
    }
    const needsGiveBack = source.kind === 'session_plan_offer';
    const takes: BoundTaskVersion[] = [];
    const acquired: BoundTaskVersion[] = [];
    try {
        const { scope, selected, outside } = await readPlanStartTasks(execute, taskIds);
        const retained = await route(selected, outside);
        // Recipients still omit work already given elsewhere. They cannot take for the lead.
        if (!ownsSession) return {};
        const rows = selected.filter(todo => !retained || retained.has(todo.id)).map(todo => {
            if (todo.readiness?.ready === false && todo.readiness.reason === 'on_hold') throw taskFailure('on_hold');
            return { todo, scope };
        });
        // Rejoin or refuse an existing claim before writing any new claims on this press.
        const claimed = rows.filter(({ todo }) => todo.readiness?.ready === false && todo.readiness.reason === 'task_claimed');
        const ready = rows.filter(({ todo }) => todo.readiness?.ready === true);
        for (const { todo, scope } of [...claimed, ...ready]) {
            if (todo.version === undefined) throw taskFailure('task_version_unavailable');
            const taskId = todo.id;
            const key = JSON.stringify([source.kind, sessionId, source.id, taskId]);
            const takeKey = needsGiveBack ? makeTodoGiveBackTakeKeyV1(key) : key;
            const reply = await execute('tasks.internal.transition', {
                taskId, scope, expectedVersion: todo.version, state: 'started',
                claim: { kind: 'take', attemptBinding: { sessionId }, takeKey },
            }).then(
                value => {
                    const parsed = InternalTaskTransitionOutputSchema.safeParse(value);
                    return parsed.success ? parsed.data : null;
                }, error => {
                    if (isActionOutcomeUnknownErrorCodeV1(readActionErrorCodeV1(error))) return null;
                    throw error;
                });
            if (reply?.status === 'applied' && reply.todo.version !== undefined) {
                const take = { taskId, scope: reply.scope, expectedVersion: reply.todo.version };
                takes.push(take);
                if (reply.beforeTake !== undefined) acquired.push({ ...take, beforeTake: reply.beforeTake });
                else if (!needsGiveBack && todo.readiness?.ready === true) acquired.push(take);
                continue;
            }
            if (!reply || reply.status === 'uncertain' || reply.status === 'applied') {
                markTakeUnconfirmed(() => readTask(execute, taskId).then(() => true, () => false));
                return null;
            }
            throw taskFailure('reason' in reply ? reply.reason : 'task_take_unavailable');
        }
    } catch (error) {
        await releasePlanTakes(execute, acquired, sessionId);
        throw error;
    }
    return {
        ...(takes.length > 0 ? { release: () => releasePlanTakes(execute, takes, sessionId) } : {}),
        ...(needsGiveBack && acquired.length > 0 ? { releaseAcquired: () => releasePlanTakes(execute, acquired, sessionId, 'backlog') } : {}),
    };
}
