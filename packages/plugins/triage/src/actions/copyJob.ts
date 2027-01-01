import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { isPluginActionApprovalRequestCreated, type PluginActionInputById, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { throwIfAborted } from '@happier-dev/plugin-sdk/async';
import { INTERNAL_TASK_SOURCE_V1, type TriageEntryRefV1 } from '@happier-dev/plugin-sdk/protocol';
import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { configuredSourceInstanceIsOwnedBy, findConfiguredSourceInstanceRow } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { sameTriageEntryReference, sameTriageSourceIdentity } from '../corpus/identity/components.js';
import { mintTriageOpaqueIdV1 } from '../opaqueId.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { isTriageHostActionCaller, resolveTriageCallerSource } from './callerSource.js';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import { createTriageReobserveEntryActionHandler } from './reobserveEntry.js';
import { writeTask } from './tasks.js';
import type { TriageCopyJobInputV1, TriageCopyJobResultV1 } from './tasksProtocol.js';

type Task = Extract<PluginActionResultById['tasks.internal.read'], { status: 'applied' }>['todo'];
type CopyAttempt = NonNullable<Task['trackerCopyAttempt']>;
type ReviewedItem = NonNullable<TriageCopyJobInputV1['items']>[number];
type AutomaticTask = NonNullable<Extract<TriageCopyJobInputV1, { jobTaskId: string }>['automaticTasks']>[number];
type CopyItem = Extract<TriageCopyJobResultV1, { kind: 'copied' }>['items'][number];
type EditCopy = Extract<PluginActionInputById['tasks.internal.edit'], { trackerCopy: unknown }>['trackerCopy'];

const reobserve = createTriageReobserveEntryActionHandler();

async function readCopyAttemptPlace(attempt: CopyAttempt, context: TriageDataActionContext): Promise<string | undefined> {
    const options = { signal: context.signal };
    const { sourceInstances } = bindCorpusCollections(requireTriageAccountStorage(context));
    const row = await findConfiguredSourceInstanceRow(sourceInstances, attempt.sourceInstanceId, options);
    const connection = row && configuredSourceInstanceIsOwnedBy(row.value, attempt.source)
        ? row.value.configured.locator?.displayLabel : undefined;
    const admitted = await resolveTriageCallerSource(context, options, attempt.source).catch(() => {
        throwIfAborted(context.signal);
        return undefined;
    });
    const name = admitted?.kind === 'source' ? admitted.caller.contribution.descriptor?.displayName : undefined;
    return name && connection && name !== connection ? `${name} (${connection})` : name ?? connection;
}

function isCopyDestination(attempt: CopyAttempt, destination: TriageCopyJobInputV1['destination']): boolean {
    return attempt.sourceInstanceId === destination.sourceInstanceId && attempt.kindId === destination.kindId
        && sameTriageSourceIdentity(attempt.source, destination.source);
}

async function copyItem(
    item: ReviewedItem,
    destination: TriageCopyJobInputV1['destination'],
    task: Task,
    confirmedVersion: Task['version'],
    automatic: AutomaticTask | undefined,
    readPlace: (attempt: CopyAttempt) => Promise<string | undefined>,
    context: TriageDataActionContext,
): Promise<CopyItem> {
    const { taskId } = item;
    const made = (entryRef: TriageEntryRefV1, number?: string, url?: string): CopyItem => ({
        taskId, outcome: { kind: 'made', entryRef, ...(number === undefined ? {} : { number }), ...(url === undefined ? {} : { url }) },
    });
    const refused = (reason: string): CopyItem => ({ taskId, outcome: { kind: 'refused', reason } });
    const linked = (about: TriageEntryRefV1): CopyItem => {
        return sameTriageSourceIdentity(about.source, destination.source) && about.kindId === destination.kindId
            ? made(about) : refused('task_already_linked');
    };
    if (task.about !== undefined) return linked(task.about);
    if (task.version === undefined) return refused('task_version_unavailable');

    let version = task.version;
    const unknown = (failure?: Extract<CopyItem['outcome'], { kind: 'unknown' }>['failure']): CopyItem => ({
        taskId, outcome: { kind: 'unknown', expectedVersion: version, ...(failure === undefined ? {} : { failure }) },
    });
    async function alreadyCopying(attempt: CopyAttempt): Promise<CopyItem> {
        const place = await readPlace(attempt);
        return { taskId, outcome: { kind: 'alreadyCopying', ...(place === undefined ? {} : { place }) } };
    }

    async function automaticOutcome(current: Task): Promise<CopyItem | undefined> {
        if (!automatic) return undefined;
        if (current.about !== undefined) return linked(current.about);
        const attempt = current.trackerCopyAttempt;
        if (attempt && !isCopyDestination(attempt, destination)) {
            return attempt.refused ? refused('task_job_changed') : alreadyCopying(attempt);
        }
        if (current.creationIntent !== 'tracker_copy' || current.title !== automatic.title || current.notes !== automatic.notes) {
            return refused('task_job_changed');
        }
        if (attempt && !attempt.refused) return unknown();
        return undefined;
    }

    async function edit(trackerCopy: EditCopy) {
        const result = await context.services.actions.execute('tasks.internal.edit', {
            taskId, expectedVersion: version, trackerCopy,
        }, trackerCopy.kind === 'begin' ? { signal: context.signal } : undefined);
        if (isPluginActionApprovalRequestCreated(result)) return { status: 'refused' as const, reason: 'approvalRequired' };
        if (result.status === 'applied' && result.todo.version !== undefined) version = result.todo.version;
        return result;
    }

    async function settleCopy(
        receipt: Exclude<EditCopy, { kind: 'begin' }>,
        failure?: Extract<CopyItem['outcome'], { kind: 'unknown' }>['failure'],
    ): Promise<CopyItem | undefined> {
        for (;;) {
            const result = await edit(receipt);
            if (result.status === 'applied') return undefined;
            if (result.status !== 'refused') return unknown(failure);
            if (result.reason !== 'task_version_conflict') return refused(result.reason);

            // The provider already answered. Refresh the receipt version without repeating the provider write.
            const read = await context.services.actions.execute('tasks.internal.read', { taskId });
            if (isPluginActionApprovalRequestCreated(read)) return refused('approvalRequired');
            if (read.status === 'refused') return refused(read.reason);
            if (read.status !== 'applied') return unknown(failure);
            if (read.todo.about !== undefined) {
                return receipt.kind === 'bind' && sameTriageEntryReference(read.todo.about, receipt.entryRef)
                    ? undefined : refused('task_already_linked');
            }
            const attempt = read.todo.trackerCopyAttempt;
            if (attempt?.id !== receipt.id) {
                return attempt && !attempt.refused ? alreadyCopying(attempt) : refused('task_tracker_copy_attempt_changed');
            }
            if (attempt.refused) return receipt.kind === 'refused' ? undefined : refused('task_tracker_copy_attempt_changed');
            if (read.todo.version === undefined) return refused('task_version_unavailable');
            version = read.todo.version;
        }
    }

    async function bind(id: string, entryRef: TriageEntryRefV1, number?: string, url?: string) {
        return await settleCopy({ kind: 'bind', id, entryRef }) ?? made(entryRef, number, url);
    }

    const earlier = task.trackerCopyAttempt;
    const pending = earlier?.refused === true ? undefined : earlier;
    const sameDestination = earlier !== undefined && isCopyDestination(earlier, destination);
    if (automatic) {
        const outcome = await automaticOutcome(task);
        if (outcome) return outcome;
    }
    if (pending && !sameDestination) return alreadyCopying(pending);
    if (pending?.recoveryScope !== undefined) {
        const entryRef = { source: pending.source, kindId: pending.kindId, collisionScope: pending.recoveryScope, entryId: pending.id };
        try {
            const observed = await reobserve({ v: 1, sourceInstanceId: pending.sourceInstanceId, entryRef }, context);
            if (observed.kind === 'observed' && observed.observation.outcome.kind === 'present') {
                return await bind(pending.id, entryRef, observed.observation.outcome.snapshot.designation, observed.observation.outcome.locator.webUrl);
            }
        } catch {
            throwIfAborted(context.signal);
        }
    }
    if (pending && confirmedVersion !== version) return unknown();

    let started: string | undefined;
    let interrupted: CopyItem | undefined;
    try {
        const result = await writeTask({
            role: 'create',
            input: { v: 1, ...destination, fields: item.fields },
            prepareCopy: async (recoveryScope) => {
                const id = sameDestination && earlier.recoveryScope === recoveryScope
                    && (pending === undefined || recoveryScope !== undefined)
                    ? earlier.id : mintTriageOpaqueIdV1();
                const begin: EditCopy = {
                    kind: 'begin',
                    attempt: {
                        id, source: destination.source, sourceInstanceId: destination.sourceInstanceId, kindId: destination.kindId,
                        ...(recoveryScope === undefined ? {} : { recoveryScope }),
                    },
                    ...(pending === undefined ? {} : { replacesAttemptId: pending.id }),
                };
                let receipt = await edit(begin);
                if (automatic && receipt.status === 'refused' && receipt.reason === 'task_version_conflict') {
                    const read = await context.services.actions.execute('tasks.internal.read', { taskId }, { signal: context.signal });
                    if (isPluginActionApprovalRequestCreated(read)) return { refusal: 'approvalRequired' };
                    if (read.status !== 'applied') return { refusal: 'reason' in read ? read.reason : 'task_job_unavailable' };
                    if (read.todo.ownerAccountId !== task.ownerAccountId) return { refusal: 'task_job_not_owned' };
                    if (read.todo.version === undefined) return { refusal: 'task_version_unavailable' };
                    version = read.todo.version;
                    interrupted = await automaticOutcome(read.todo);
                    if (interrupted) return { refusal: 'task_job_changed' };
                    receipt = await edit(begin);
                }
                if (receipt.status !== 'applied' || receipt.todo.version === undefined) {
                    return { refusal: receipt.status === 'refused' && receipt.reason !== 'task_version_conflict' ? receipt.reason : 'task_tracker_copy_pending' };
                }
                started = id;
                return { id };
            },
        }, context);
        if (interrupted) return interrupted;
        if (result.kind === 'applied') {
            if (started === undefined) return unknown();
            return await bind(started, { source: destination.source, ...result.observation.localRef },
                result.observation.snapshot.designation, result.observation.locator.webUrl);
        }
        if (result.kind === 'uncertain') return unknown(result.failure);
        if (result.kind === 'refused' && result.reason === 'task_tracker_copy_pending') return unknown();
        if (started !== undefined) {
            const stopped = await settleCopy({ kind: 'refused', id: started }, result.kind === 'failed' ? result.failure : undefined);
            if (stopped) return stopped;
        }
        return result.kind === 'refused'
            ? refused(result.reason)
            : { taskId, outcome: { kind: 'refused', reason: result.failure.code, failure: result.failure } };
    } catch (error) {
        if (isPluginError(error) && error.code === 'action_interactive_review_required') {
            // The host proves the child write stopped at review. Keep its UUID
            // so that confirming this exact source input can resume the press.
            if (started !== undefined) {
                try { await settleCopy({ kind: 'refused', id: started }); }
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
    const automatic = 'automaticTasks' in input ? input.automaticTasks : undefined;
    const targets = 'taskIds' in input ? input.taskIds : undefined;
    if ((automatic && (confirmed || targets || input.items)) || (targets && input.items)) {
        return { kind: 'refused', reason: 'task_job_changed' };
    }
    const automaticTasks = automatic && new Map(automatic.map(task => [task.taskId, task]));
    const targetIds = targets && new Set(targets);
    const confirmedVersions = new Map(confirmed?.map(({ taskId, expectedVersion }) => [taskId, expectedVersion]));
    if (confirmedVersions.size > 0 && (context.agentCaller !== false || context.authority !== 'present_user')) {
        return { kind: 'refused', reason: 'invalidCaller' };
    }
    const options = { signal: context.signal };
    let jobTaskId: string;
    let reviewed = input.items;
    if ('draft' in input) {
        const { plan } = input.draft;
        reviewed = input.items;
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
        descendantsOf: { ownerAccountId: job.scope.accountId, taskId: jobTaskId, savedPlanParts: true },
    }, options);
    if (isPluginActionApprovalRequestCreated(graph) || graph.status !== 'ok' || graph.descendantsOf?.complete !== true) {
        return { kind: 'refused', reason: 'task_job_unavailable' };
    }
    if (reviewed === undefined && !graph.descendantsOf.savedPlan) return { kind: 'refused', reason: 'task_job_unavailable' };
    const parts = graph.todos.filter(todo => todo.group !== true);
    if (parts.some(todo => todo.ownerAccountId !== undefined && todo.ownerAccountId !== job.scope.accountId)) {
        return { kind: 'refused', reason: 'task_job_not_owned' };
    }
    const tasks = new Map([job.todo, ...parts].map(todo => [todo.id, todo]));
    const items = reviewed === undefined
        ? new Map([...tasks.values()].map(task => [task.id, { taskId: task.id, fields: {
            title: task.title, ...(task.notes ? { body: task.notes } : {}),
        } }]))
        : new Map(reviewed.map(item => [item.taskId, item]));
    if ((reviewed !== undefined && (items.size !== reviewed.length || items.size !== tasks.size || [...tasks.keys()].some(id => !items.has(id))))
        || (confirmed !== undefined && confirmedVersions.size !== confirmed.length)
        || (automatic && automaticTasks?.size !== automatic.length)
        || (targets && (targetIds?.size !== targets.length || targets.some(id => !tasks.has(id))))
        || (targetIds && [...confirmedVersions.keys()].some(id => !targetIds.has(id)))
        || [...confirmedVersions.keys()].some(id => !tasks.has(id))) {
        return { kind: 'refused', reason: 'task_job_changed' };
    }
    const places = new Map<string, Promise<string | undefined>>();
    const readPlace = (attempt: CopyAttempt) => {
        const key = attempt.sourceInstanceId;
        const known = places.get(key);
        if (known) return known;
        const place = readCopyAttemptPlace(attempt, context).catch(() => {
            throwIfAborted(context.signal);
            return undefined;
        });
        places.set(key, place);
        return place;
    };
    const outcomes: CopyItem[] = [];
    for (const id of automaticTasks?.keys() ?? tasks.keys()) {
        if (targetIds && !targetIds.has(id)) continue;
        const task = tasks.get(id);
        const item = items.get(id);
        if (!task || !item) {
            outcomes.push({ taskId: id, outcome: { kind: 'refused', reason: 'task_job_changed' } });
            continue;
        }
        if (automaticTasks && task.about !== undefined) continue;
        throwIfAborted(context.signal);
        outcomes.push(await copyItem(item, input.destination, task, confirmedVersions.get(id), automaticTasks?.get(id), readPlace, context));
    }
    return { kind: 'copied', jobTaskId, items: outcomes };
};
