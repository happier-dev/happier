import { type AuthoredPlanV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import type { PlanCardContent } from '../planCardModel';

/** Project the edited words back onto the full authored plan, keeping the fields it didn't expose. */
export function reviseAuthoredPlan<T extends AuthoredPlanV1>(plan: T, draft: PlanCardContent) {
    const groups = new Map(draft.groups.map(group => [group.id, group]));
    const originalTasks = new Map(plan.tasks?.map(task => [`task:${task.id}:title`, task]));
    const usedTaskIds = new Set(plan.tasks?.map(task => task.id));
    const retainedTaskIds = new Set(draft.steps.flatMap(step => {
        const original = originalTasks.get(step.id);
        return original ? [original.id] : [];
    }));
    const milestones = new Map(plan.milestones?.map((row, index) => [`milestone:${index}:title`, row]));
    const retainedMilestoneIds = new Set((groups.get('milestones:label')?.items ?? []).flatMap(step => {
        const id = milestones.get(step.id)?.id;
        return id ? [id] : [];
    }));
    const tasks = draft.steps.map(step => {
        const original = originalTasks.get(step.id);
        let id = original?.id ?? step.id;
        if (!original) {
            while (usedTaskIds.has(id)) id = `task-${id}`;
            usedTaskIds.add(id);
        }
        return {
            ...original,
            id,
            title: step.title,
            details: step.detail ?? (original?.details?.trim() === '' ? original.details : undefined),
            ...(original?.blockedBy ? { blockedBy: original.blockedBy.filter(id => retainedTaskIds.has(id)) } : {}),
            ...(original?.baseFromTaskId && !retainedTaskIds.has(original.baseFromTaskId) ? { baseFromTaskId: undefined } : {}),
            ...(original?.milestoneId && !retainedMilestoneIds.has(original.milestoneId) ? { milestoneId: undefined } : {}),
            ...(step.howTested !== undefined && step.howTested !== original?.howTested
                ? { howTested: step.howTested.trim() || undefined } : {}),
        };
    });
    const checks = new Map(plan.checks?.map((row, index) => [`check:${index}`, row]));
    return {
        ...plan,
        summary: draft.text,
        sections: plan.sections.map((section, index) => ({
            ...section, items: groups.get(`section:${index}:title`)?.items.map(step => step.title) ?? [],
        })),
        ...(plan.milestones ? { milestones: (groups.get('milestones:label')?.items ?? []).map(step => {
            const original = milestones.get(step.id);
            return { ...original, title: step.title, details: step.detail ?? (original?.details === '' ? '' : undefined) };
        }) } : {}),
        ...(plan.risks || draft.watchOut.length ? { risks: draft.watchOut } : {}),
        ...(plan.tasks || tasks.length ? { tasks } : {}),
        ...(plan.checks || draft.checks.length ? { checks: draft.checks.map(({ id, name, measure }) => ({
            ...checks.get(id), name, measure,
        })) } : {}),
    };
}
