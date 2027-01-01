import * as React from 'react';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useAutomation } from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useHeldWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSetsById';
import { t } from '@/text';

const NO_IDS: readonly string[] = [];

/** "Works on Shop computer now", "Only this one. The next stays on Studio Mac". */
export type MovedOccurrence = Readonly<{ title: string; detail: string }>;

/** A date that works somewhere else than its schedule does. */
export function useMovedOccurrence(input: Readonly<{
    summary: Pick<WorkflowRunSummaryV1, 'state' | 'origin' | 'machineId' | 'errorCode'>;
    machine: MachinePresenceSummary;
    serverId: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    enabled: boolean;
}>): MovedOccurrence | null {
    const { state, origin, machineId } = input.summary;
    // A date that moved to a cloud computer has none until that one is there. One the Home couldn't start says why instead.
    const inCloud = machineId === null && state === 'queued' && !input.summary.errorCode;
    const scheduled = input.enabled && (machineId !== null || inCloud) && (state === 'queued' || state === 'claimed' || state === 'running')
        && origin.kind === 'automation' && origin.cause?.kind === 'trigger' && origin.cause.triggerKind === 'schedule';
    const automation = useAutomation(scheduled ? origin.automationId : '', { serverId: input.serverId });
    const assigned = automation?.assignments.filter(assignment => assignment.enabled !== false) ?? [];
    const cloudAutomationId = scheduled && inCloud ? origin.automationId : '';
    const cloudAutomationIds = React.useMemo(() => cloudAutomationId ? [cloudAutomationId] : NO_IDS, [cloudAutomationId]);
    const project = useHeldWorkflowTriggerSets(cloudAutomationIds, input.accountLifetime).get(cloudAutomationId)?.project;
    // A schedule that always makes its computer has none before it starts either, and didn't move.
    const staysHere = inCloud && (!project?.machineId || project.sessionPlacement?.kind === 'preset');
    const usual = scheduled && !staysHere && assigned.length > 0 && !assigned.some(assignment => assignment.machineId === machineId)
        ? assigned[0]!.machineId : '';
    const usualMachine = useMachinePresenceSummary(input.serverId, usual, input.accountLifetime);
    const works = inCloud ? t('workflows.waiting.worksInCloud')
        : input.machine.sentenceName ? t('workflows.waiting.worksOn', { machine: input.machine.sentenceName }) : null;
    return usual && works && usualMachine.sentenceName
        ? { title: works,
            detail: t('workflows.waiting.onlyThisOne', { usual: usualMachine.sentenceName }) } : null;
}
