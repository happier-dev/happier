import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    admitSelectedTaskStartsV1,
    InternalTaskReadOutputSchema,
    InternalTaskTransitionOutputSchema,
    type InternalTaskPlanCreateInputSchema,
    type InternalTaskScope,
} from '@happier-dev/protocol/actions/internalTaskActions';
import { log } from '@/log';
import { t } from '@/text';

type BoundTaskVersion = Readonly<{ taskId: string; scope: InternalTaskScope; expectedVersion: number }>;
type ExecuteTask = (action: 'tasks.internal.read' | 'tasks.internal.list' | 'tasks.internal.transition', input: unknown) => Promise<unknown>;

/** Why the plan's Tasks weren't taken, in the words the card shows. Nothing was started. */
export function taskFailure(code: string) {
    const words = code === 'task_claimed' ? t('session.planOutput.taskTaken')
        : code === 'task_version_conflict' || code === 'task_claim_lost' ? t('session.planOutput.saveConflict')
        : t('session.planOutput.tasksUnavailable');
    return Object.assign(new Error(words), { code });
}

async function readTask(executeValue: ExecuteTask, taskId: string) {
    const reply = InternalTaskReadOutputSchema.parse(await executeValue('tasks.internal.read', { taskId }));
    if (reply.status === 'applied') return reply;
    throw taskFailure('reason' in reply ? reply.reason : 'task_read_unavailable');
}

async function releasePlanTakes(execute: ExecuteTask, takes: readonly BoundTaskVersion[], sessionId: string) {
    for (const take of takes) {
        try {
            const reply = InternalTaskTransitionOutputSchema.parse(await execute('tasks.internal.transition', {
                ...take, state: 'unstarted', claim: { kind: 'release', attemptBinding: { sessionId } },
            }));
            if (reply.status !== 'applied') throw taskFailure('reason' in reply ? reply.reason : 'unavailable');
        } catch (error) {
            log.log(`[PlanStart] Task release failed: ${readActionErrorCodeV1(error) ?? 'unknown'}`);
        }
    }
}

type PlanSource = ReturnType<typeof InternalTaskPlanCreateInputSchema.parse>['plan']['source'];

/** Take the work before sending Start. A pre-send refusal only unwinds Takes made by this press. */
export async function takePlanTasks(
    execute: ExecuteTask,
    sessionId: string,
    source: PlanSource,
    taskIds: readonly string[],
    markTakeUnconfirmed: (check: () => Promise<boolean>) => void,
): Promise<{ release?: () => Promise<void> } | null> {
    const takes: BoundTaskVersion[] = [];
    const acquired: BoundTaskVersion[] = [];
    try {
        const admission = await admitSelectedTaskStartsV1(execute, taskIds.map(taskId => ({ taskId })));
        if (admission.status !== 'ok') throw taskFailure('reason' in admission ? admission.reason : 'task_read_unavailable');
        const byId = new Map(admission.todos.filter(todo => (todo.ownerAccountId ?? admission.scope.accountId) === admission.scope.accountId)
            .map(todo => [todo.id, todo]));
        const rows = taskIds.map(taskId => {
            const todo = byId.get(taskId);
            if (!todo) throw taskFailure('task_read_unavailable');
            if (todo.readiness?.ready === false && todo.readiness.reason === 'on_hold') throw taskFailure('on_hold');
            return { todo, scope: admission.scope };
        });
        // Rejoin or refuse an existing claim before writing any new claims on this press.
        const claimed = rows.filter(({ todo }) => todo.readiness?.ready === false && todo.readiness.reason === 'task_claimed');
        const ready = rows.filter(({ todo }) => todo.readiness?.ready === true);
        for (const { todo, scope } of [...claimed, ...ready]) {
            if (todo.version === undefined) throw taskFailure('task_version_unavailable');
            const taskId = todo.id;
            const takeKey = JSON.stringify([source.kind, sessionId, source.id, taskId]);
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
                if (todo.readiness?.ready === true) acquired.push(take);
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
    return takes.length > 0 ? { release: () => releasePlanTakes(execute, takes, sessionId) } : {};
}
