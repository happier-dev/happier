import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useAutomation } from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/** "Works on Shop computer now", "Only this one. The next stays on Studio Mac". */
export type MovedOccurrence = Readonly<{ title: string; detail: string }>;

/** A date that works somewhere else than its schedule does. */
export function useMovedOccurrence(input: Readonly<{
    summary: Pick<WorkflowRunSummaryV1, 'state' | 'origin' | 'machineId'>;
    machine: MachinePresenceSummary;
    serverId: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    enabled: boolean;
}>): MovedOccurrence | null {
    const { state, origin, machineId } = input.summary;
    const scheduled = input.enabled && machineId !== null && (state === 'queued' || state === 'claimed' || state === 'running')
        && origin.kind === 'automation' && origin.cause?.kind === 'trigger' && origin.cause.triggerKind === 'schedule';
    const automation = useAutomation(scheduled ? origin.automationId : '', { serverId: input.serverId });
    const assigned = automation?.assignments.filter(assignment => assignment.enabled !== false) ?? [];
    const usual = scheduled && assigned.length > 0 && !assigned.some(assignment => assignment.machineId === machineId)
        ? assigned[0]!.machineId : '';
    const usualMachine = useMachinePresenceSummary(input.serverId, usual, input.accountLifetime);
    return usual && input.machine.sentenceName && usualMachine.sentenceName
        ? { title: t('workflows.waiting.worksOn', { machine: input.machine.sentenceName }),
            detail: t('workflows.waiting.onlyThisOne', { usual: usualMachine.sentenceName }) } : null;
}
