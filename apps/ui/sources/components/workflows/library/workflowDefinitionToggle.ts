import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { accountWorkflowTriggerSets } from '@/sync/domains/workflows/workflowTriggerQuery';
import { isWorkflowLibraryTriggerSetOff } from './workflowLibraryCollection';

export function groupAccountWorkflowTriggerSets(sets: readonly WorkflowTriggerSetV1[]) {
    const byDefinition = new Map<string, WorkflowTriggerSetV1[]>();
    for (const set of accountWorkflowTriggerSets(sets)) {
        if (set.target?.kind !== 'workflow') continue;
        const existing = byDefinition.get(set.target.ref);
        if (existing) existing.push(set);
        else byDefinition.set(set.target.ref, [set]);
    }
    return byDefinition;
}

/**
 * Switches a saved Workflow on or off as a whole, so its triggers keep their own switches. A single trigger that is off
 * by its own switch goes on itself; which of several to switch on is chosen in the editor, so nothing is offered then.
 */
export function readDefinitionToggle(sets: readonly WorkflowTriggerSetV1[]) {
    const switchable = sets.filter(set => set.triggers.length > 0 && !set.turnOffPending && !set.contentLost
        && set.legacy?.lockedReason !== 'review_required');
    const off = switchable.every(isWorkflowLibraryTriggerSetOff);
    const targets = switchable.filter(set => isWorkflowLibraryTriggerSetOff(set) === off).flatMap((set): { automationId: string; triggerId: typeof set.triggers[number]['id'] | null }[] => {
        if (set.triggers.some(trigger => trigger.enabled)) return [{ automationId: set.automationId, triggerId: null }];
        return set.triggers.length === 1 ? [{ automationId: set.automationId, triggerId: set.triggers[0]!.id }] : [];
    });
    return targets.length === 0 ? null : {
        off,
        targets,
        labelKey: off ? 'workflows.triggers.popover.turnOn' as const : 'workflows.triggers.popover.turnOff' as const,
    };
}
