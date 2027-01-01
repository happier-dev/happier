import type { InternalTaskListOutput, InternalTaskPlanCreateInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { readTodoClaimedSessionIdV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { resolvePieceGroup } from '@happier-dev/plugin-ui/presentation';

import type { PlanVersionPhase } from './planTaskSaveState';

type JobList = Extract<InternalTaskListOutput, { status: 'ok' }>;
type Plan = ReturnType<typeof InternalTaskPlanCreateInputSchema.parse>['plan'];

/** The saved job with a new version of its plan laid over it: its phases, what it has now, what is added and what falls away. */
export function projectPlanVersionPicture(input: Readonly<{
    list: JobList;
    ownerAccountId: string;
    jobTaskId: string;
    plan: Plan;
    comparison: Readonly<{ added: readonly string[]; addedPhases: readonly number[]; removable: readonly string[] }>;
}>): readonly PlanVersionPhase[] {
    const { list, ownerAccountId, jobTaskId, plan, comparison } = input;
    // The list arrives newest first; a job stands in the order it was saved in. Finished work has left that order and leads.
    const saved = new Map(list.undoneOrder.map((id, index) => [id, index]));
    const own = new Map(list.todos.filter(todo => (todo.ownerAccountId ?? list.scope.accountId) === ownerAccountId).map(todo => [todo.id, todo]));
    const inside = (id: string) => {
        const seen = new Set<string>();
        for (let at = own.get(id)?.parentId; at !== undefined && !seen.has(at); at = own.get(at)?.parentId) {
            if (at === jobTaskId) return true;
            seen.add(at);
        }
        return false;
    };
    const todos = [...own.values()].filter(todo => inside(todo.id))
        .sort((a, b) => (saved.get(a.id) ?? -1) - (saved.get(b.id) ?? -1) || a.createdAt - b.createdAt);
    const gone = new Set(comparison.removable);
    const parents = new Map(todos.map(todo => [todo.id, todo]));
    const phases = new Map<string, { key: string; title: string; tasks: PlanVersionPhase['tasks'][number][] }>();
    const phase = (key: string, title: string) => {
        const found = phases.get(key) ?? { key, title, tasks: [] };
        phases.set(key, found);
        return found;
    };
    for (const todo of todos) if (todo.group) phase(todo.id, todo.title);
    for (const todo of todos) {
        if (todo.group) continue;
        let parent = todo.parentId === undefined ? undefined : parents.get(todo.parentId);
        while (parent && !parent.group) parent = parent.parentId === undefined ? undefined : parents.get(parent.parentId);
        const sessionId = todo.state === 'started' && !gone.has(todo.id) ? readTodoClaimedSessionIdV1(todo) : undefined;
        phase(parent?.id ?? '', parent?.title ?? '').tasks.push({ id: todo.id, title: todo.title,
            state: gone.has(todo.id) ? 'gone' : resolvePieceGroup(todo) ?? 'waiting',
            ...(sessionId === undefined ? {} : { claim: { sessionId, readiness: todo.readiness } }) });
    }
    const milestones = plan.milestones ?? [];
    const savedPhase = new Map([...phases.values()].map(({ key, title }) => [title, key]));
    const added = new Set(comparison.added);
    const newPhases = new Set(comparison.addedPhases);
    const keyOf = new Map<string, string>();
    milestones.forEach(({ id, title }, position) => {
        const key = newPhases.has(position) ? `new-phase:${position}` : savedPhase.get(title) ?? `plan-phase:${position}`;
        if (id !== undefined) keyOf.set(id, key);
        if (newPhases.has(position)) phase(key, title);
    });
    const titleOf = new Map(milestones.flatMap(({ id, title }) => id === undefined ? [] : [[id, title]]));
    for (const task of plan.tasks) {
        if (!added.has(task.id)) continue;
        const key = task.milestoneId === undefined ? '' : keyOf.get(task.milestoneId) ?? '';
        phase(key, task.milestoneId === undefined ? '' : titleOf.get(task.milestoneId) ?? '').tasks.push({ id: `new:${task.id}`, title: task.title, state: 'new' });
    }
    return [...phases.values()];
}
