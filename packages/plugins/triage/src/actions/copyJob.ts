import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { isPluginActionApprovalRequestCreated, type PluginActionInputById, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { throwIfAborted } from '@happier-dev/plugin-sdk/async';
import { INTERNAL_TASK_SOURCE_V1, type TriageEntryRefV1 } from '@happier-dev/plugin-sdk/protocol';
import { sameTriageSourceIdentity } from '../corpus/identity/components.js';
import { mintTriageOpaqueIdV1 } from '../opaqueId.js';
import { isTriageHostActionCaller } from './callerSource.js';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import { createTriageReobserveEntryActionHandler } from './reobserveEntry.js';
import { writeTask } from './tasks.js';
import type { TriageCopyJobInputV1, TriageCopyJobResultV1 } from './tasksProtocol.js';

type Task = Extract<PluginActionResultById['tasks.internal.read'], { status: 'applied' }>['todo'];
type CopyItem = Extract<TriageCopyJobResultV1, { kind: 'copied' }>['items'][number];
type EditCopy = Extract<PluginActionInputById['tasks.internal.edit'], { trackerCopy: unknown }>['trackerCopy'];

const reobserve = createTriageReobserveEntryActionHandler();

async function copyItem(
    item: TriageCopyJobInputV1['items'][number],
    destination: TriageCopyJobInputV1['destination'],
    task: Task,
    confirmedVersion: Task['version'],
    context: TriageDataActionContext,
): Promise<CopyItem> {
    const { taskId } = item;
    const made = (entryRef: TriageEntryRefV1): CopyItem => ({ taskId, outcome: { kind: 'made', entryRef } });
    const refused = (reason: string): CopyItem => ({ taskId, outcome: { kind: 'refused', reason } });
    if (task.about !== undefined) {
        return sameTriageSourceIdentity(task.about.source, destination.source) && task.about.kindId === destination.kindId
            ? made(task.about) : refused('task_already_linked');
    }
    if (task.version === undefined) return refused('task_version_unavailable');

    let version = task.version;
    const unknown = (failure?: Extract<CopyItem['outcome'], { kind: 'unknown' }>['failure']): CopyItem => ({
        taskId, outcome: { kind: 'unknown', expectedVersion: version, ...(failure === undefined ? {} : { failure }) },
    });
    async function edit(trackerCopy: EditCopy) {
        const result = await context.services.actions.execute('tasks.internal.edit', {
            taskId, expectedVersion: version, trackerCopy,
        }, trackerCopy.kind === 'begin' ? { signal: context.signal } : undefined);
        if (isPluginActionApprovalRequestCreated(result)) return { status: 'refused' as const, reason: 'approvalRequired' };
        if (result.status === 'applied' && result.todo.version !== undefined) version = result.todo.version;
        return result;
    }

    async function bind(id: string, entryRef: TriageEntryRefV1) {
        const result = await edit({ kind: 'bind', id, entryRef });
        return result.status === 'applied' ? made(entryRef) : unknown();
    }

    const earlier = task.trackerCopyAttempt;
    const pending = earlier?.refused === true ? undefined : earlier;
    const sameDestination = earlier !== undefined && earlier.sourceInstanceId === destination.sourceInstanceId
        && sameTriageSourceIdentity(earlier.source, destination.source) && earlier.kindId === destination.kindId;
    if (pending?.recoveryScope !== undefined) {
        const entryRef = { source: pending.source, kindId: pending.kindId, collisionScope: pending.recoveryScope, entryId: pending.id };
        try {
            const observed = await reobserve({ v: 1, sourceInstanceId: pending.sourceInstanceId, entryRef }, context);
            if (observed.kind === 'observed' && observed.observation.outcome.kind === 'present') {
                return await bind(pending.id, entryRef);
            }
        } catch {
            throwIfAborted(context.signal);
        }
    }
    if (pending && (confirmedVersion !== version || !sameDestination)) return unknown();

    let started: string | undefined;
    try {
        const result = await writeTask({
            role: 'create',
            input: { v: 1, ...destination, fields: item.fields },
            prepareCopy: async (recoveryScope) => {
                const id = sameDestination && earlier.recoveryScope === recoveryScope
                    && (pending === undefined || recoveryScope !== undefined)
                    ? earlier.id : mintTriageOpaqueIdV1();
                const receipt = await edit({
                    kind: 'begin',
                    attempt: {
                        id, source: destination.source, sourceInstanceId: destination.sourceInstanceId, kindId: destination.kindId,
                        ...(recoveryScope === undefined ? {} : { recoveryScope }),
                    },
                    ...(pending === undefined ? {} : { replacesAttemptId: pending.id }),
                });
                if (receipt.status !== 'applied' || receipt.todo.version === undefined) {
                    return { refusal: receipt.status === 'refused' && receipt.reason !== 'task_version_conflict' ? receipt.reason : 'task_tracker_copy_pending' };
                }
                started = id;
                return { id };
            },
        }, context);
        if (result.kind === 'applied') {
            if (started === undefined) return unknown();
            return await bind(started, { source: destination.source, ...result.observation.localRef });
        }
        if (result.kind === 'uncertain') return unknown(result.failure);
        if (result.kind === 'refused' && result.reason === 'task_tracker_copy_pending') return unknown();
        if (started !== undefined) {
            const settled = await edit({ kind: 'refused', id: started });
            if (settled.status !== 'applied') return unknown();
        }
        return result.kind === 'refused'
            ? refused(result.reason)
            : { taskId, outcome: { kind: 'refused', reason: result.failure.code, failure: result.failure } };
    } catch (error) {
        if (isPluginError(error) && error.code === 'action_interactive_review_required') {
            // The host proves the child write stopped at review. Keep its UUID
            // so that confirming this exact source input can resume the press.
            if (started !== undefined) {
                try { await edit({ kind: 'refused', id: started }); }
                finally { throw error; }
            }
            throw error;
        }
        throwIfAborted(context.signal);
        return unknown();
    }
}

export const copyTriageJobToTrackerV1: TriageDataActionHandler<TriageCopyJobInputV1, TriageCopyJobResultV1> = async (input, context) => {
    if (!isTriageHostActionCaller(context) || sameTriageSourceIdentity(input.destination.source, INTERNAL_TASK_SOURCE_V1)) {
        return { kind: 'refused', reason: 'invalidCaller' };
    }
    const confirmed = 'confirmMissingTasks' in input ? input.confirmMissingTasks : undefined;
    const confirmedVersions = new Map(confirmed?.map(({ taskId, expectedVersion }) => [taskId, expectedVersion]));
    if (confirmedVersions.size > 0 && (context.agentCaller !== false || context.authority !== 'present_user')) {
        return { kind: 'refused', reason: 'invalidCaller' };
    }
    const options = { signal: context.signal };
    let jobTaskId: string;
    let reviewed = input.items;
    if ('draft' in input) {
        const { plan } = input.draft;
        const reviewedIds = new Set(reviewed.map(item => item.taskId));
        if (plan.compare || plan.revision || plan.joins !== undefined || plan.tasks.some(task => task.representedBy !== undefined)
            || reviewed.length !== plan.tasks.length || reviewedIds.size !== reviewed.length
            || plan.tasks.some(task => !reviewedIds.has(task.id))) {
            return { kind: 'refused', reason: 'task_job_changed' };
        }
        const saved = await context.services.actions.execute('tasks.internal.create', { plan: { ...plan, trackerCopy: true } }, options);
        if (isPluginActionApprovalRequestCreated(saved)) return { kind: 'refused', reason: 'approvalRequired' };
        if (saved.status !== 'plan_applied' || saved.jobTaskId === undefined) {
            return { kind: 'refused', reason: 'reason' in saved ? saved.reason : 'task_job_unavailable' };
        }
        jobTaskId = saved.jobTaskId;
        const savedTasks = new Map(saved.tasks.map(task => [task.planTaskId, task.taskId]));
        const savedItems = [{ taskId: jobTaskId, fields: input.jobFields }];
        for (const item of reviewed) {
            const taskId = savedTasks.get(item.taskId);
            if (taskId === undefined) return { kind: 'refused', reason: 'task_job_changed' };
            savedItems.push({ ...item, taskId });
        }
        reviewed = savedItems;
    } else {
        jobTaskId = input.jobTaskId;
    }
    const job = await context.services.actions.execute('tasks.internal.read', { taskId: jobTaskId }, options);
    if (isPluginActionApprovalRequestCreated(job) || job.status !== 'applied' || job.todo.group !== true
        || (job.todo.ownerAccountId !== undefined && job.todo.ownerAccountId !== job.scope.accountId)) {
        return { kind: 'refused', reason: 'task_job_unavailable' };
    }
    const graph = await context.services.actions.execute('tasks.internal.list', {
        descendantsOf: { ownerAccountId: job.scope.accountId, taskId: jobTaskId },
    }, options);
    if (isPluginActionApprovalRequestCreated(graph) || graph.status !== 'ok' || graph.descendantsOf?.complete !== true) {
        return { kind: 'refused', reason: 'task_job_unavailable' };
    }
    const parts = graph.todos.filter(todo => todo.group !== true);
    if (parts.some(todo => todo.ownerAccountId !== undefined && todo.ownerAccountId !== job.scope.accountId)) {
        return { kind: 'refused', reason: 'task_job_not_owned' };
    }
    const tasks = new Map([job.todo, ...parts].map(todo => [todo.id, todo]));
    const items = new Map(reviewed.map(item => [item.taskId, item]));
    if (items.size !== reviewed.length || items.size !== tasks.size || [...tasks.keys()].some(id => !items.has(id))
        || (confirmed !== undefined && confirmedVersions.size !== confirmed.length)
        || [...confirmedVersions.keys()].some(id => !tasks.has(id))) {
        return { kind: 'refused', reason: 'task_job_changed' };
    }
    const outcomes: CopyItem[] = [];
    for (const [id, task] of tasks) {
        const item = items.get(id);
        if (item === undefined) return { kind: 'refused', reason: 'task_job_changed' };
        throwIfAborted(context.signal);
        outcomes.push(await copyItem(item, input.destination, task, confirmedVersions.get(id), context));
    }
    return { kind: 'copied', jobTaskId, items: outcomes };
};
