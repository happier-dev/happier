import * as React from 'react';
import { WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { readManagedLaunchName } from '@/components/approvals/approvalReferenceReading';
import { controllerRequired } from '@/components/settings/machines/managed/managedCreationPresentation';
import { isManagedMachineAsleep, type ManagedMachineCreationProgress } from '@/components/settings/machines/managed/managedMachineCreation';
import { presentManagedCreationRun } from '@/components/settings/machines/managed/managedCreationProgressPresentation';
import { isManagedMachineResourceAbsent } from '@/components/settings/machines/managed/managedMachineResource';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { presentWorkflowRunMachineWait } from '@/components/work/status/workflowWorkStatusFacts';
import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { readManagedMachineIncludedHours, type ManagedMachineIncludedHoursV1 } from '@/sync/ops/machines/managedMachineReadBasis';
import { t } from '@/text';

/**
 * The hours that a computer made for only this Run uses while it is on. Null for every other computer: one that is off,
 * one the person keeps after the Run, and one that was made for another Run.
 */
export function readWorkflowRunOwnComputerHours(machine: ManagedMachineReadSnapshotV1 | undefined, runId: string): ManagedMachineIncludedHoursV1 | null {
    return machine?.homeStop && machine.creationRequestId === runId && machine.archivedAt === undefined
        && machine.desired === 'start' && machine.observation?.power === 'running' ? readManagedMachineIncludedHours(machine) : null;
}

/** The computer that was ordered for a Run which then never started on it. */
export type WorkflowRunFailedStartComputer = Readonly<{
    managedId: string;
    name: string;
    /** Its Delete is accepted. Only its provider's confirmation removes the line. */
    ending: boolean;
    /** Cancelling the Run deletes it. One that is already there and has another ending is ended on its own page. */
    cancelDeletes: boolean;
}>;

/** Nothing ends such a computer by itself, so the failed Run names it. Null once it is gone or its own ending applies. */
export function readWorkflowRunFailedStartComputer(machines: readonly ManagedMachineReadSnapshotV1[] | undefined, runId: string): WorkflowRunFailedStartComputer | null {
    const machine = machines?.find(row => row.workflowRunId === runId);
    if (!machine || machine.archivedAt !== undefined || isManagedMachineResourceAbsent(machine)) return null;
    const scope = machine.creationScopeRetention;
    const cancelDeletes = machine.enrolledMachineId === undefined || scope?.effect === 'delete';
    const ending = machine.creationState !== 'active' || machine.desired === 'delete' || machine.cleanup !== undefined;
    if (!ending && scope?.endedAt !== undefined && !cancelDeletes) return null;
    return { managedId: machine.id, name: readManagedLaunchName(machine) ?? t('common.machine'),
        ending: ending || scope?.endedAt !== undefined, cancelDeletes };
}

export function useWorkflowRunFailedStartComputer(serverId: string | null | undefined,
    run: Pick<WorkflowRunSummaryV1, 'id' | 'state' | 'machineId'> | null | undefined, active: boolean): WorkflowRunFailedStartComputer | null {
    const runId = active && run?.state === 'failed' && run.machineId === null ? run.id : null;
    const homes = React.useMemo(() => runId && serverId ? [serverId] : [], [runId, serverId]);
    const { machinesByServerId } = useManagedMachineInventory(homes);
    const machines = runId && serverId ? machinesByServerId[serverId] : undefined;
    return React.useMemo(() => runId ? readWorkflowRunFailedStartComputer(machines, runId) : null, [machines, runId]);
}

/** What the Home's own row says about a computer it is still starting. Null once it is no longer on its way. */
function readComputerStartProgress(machine: ManagedMachineReadSnapshotV1): ManagedMachineCreationProgress | null {
    if (machine.creationState !== 'active' || machine.archivedAt !== undefined || machine.cleanup || machine.desired === 'delete'
        || isManagedMachineResourceAbsent(machine)) return null;
    const { id: managedId, enrolledMachineId: machineId, machineSetup } = machine;
    if (!machineId) return machine.allocation === 'bound' ? { kind: 'enrollment_pending', managedId } : { kind: 'acquiring', managedId };
    return machineSetup?.state === 'pending' || machineSetup?.state === 'running'
        ? { kind: 'setup_pending', managedId, machineId, state: machineSetup.state, machineSetup }
        : { kind: 'ready', managedId, machineId };
}

/** The current wait for a Run's cloud computer, including a Start interrupted by Suspend. */
export function describeComputerStart(machine: ManagedMachineReadSnapshotV1, controller: MachinePresenceSummary): string | null {
    const progress = readComputerStartProgress(machine);
    if (!progress) return null;
    const name = readManagedLaunchName(machine) ?? t('common.machine');
    if (machine.desired === 'stop') return t('workflows.run.waitsForMachineOnline', { machine: name });
    if (isManagedMachineAsleep(machine)) return t('managedWake.starting', { machine: name });
    if (progress.kind === 'acquiring' && controller.presenceOnline === false) return controllerRequired(controller.name);
    const start = presentManagedCreationRun(name, progress);
    return start ? joinHappierFacts(start.title, start.steps.find(step => step.state === 'running' && step.id !== 'create')?.label) : null;
}

/**
 * What happens to the computer a waiting Run needs, for every place that shows the Run. A computer the Home makes for the
 * Run speaks in the creation owner's words ("Starting Always on · Install Happier"); a saved computer the Run is assigned
 * to says that it is starting or that the Run waits for it to come online. Null for every other Run, once that computer is
 * there, and for a person the Home does not tell which computer it is. A Run whose preset has no room for another
 * computer, or whose own computer works for another Run, says so to everybody who may see the Run.
 */
export function useWorkflowRunComputerStart(serverId: string | null | undefined,
    run: Pick<WorkflowRunSummaryV1, 'id' | 'state' | 'machineId' | 'errorCode'> | null | undefined, active: boolean): string | null {
    const waiting = active && serverId && (run?.state === 'queued' || run?.state === 'claimed') ? run : null;
    const queued = waiting?.state === 'queued' ? waiting : null;
    const assigned = useMachinePresenceSummary(serverId, waiting?.machineId ?? null);
    const runId = queued?.machineId === null ? queued.id : null;
    const homes = React.useMemo(() => runId && serverId ? [serverId] : [], [runId, serverId]);
    const { machinesByServerId } = useManagedMachineInventory(homes);
    const machine = runId && serverId ? machinesByServerId[serverId]?.find(row => row.creationRequestId === runId) : undefined;
    const controller = useMachinePresenceSummary(serverId, machine?.controller?.machineId);
    const noRoom = queued?.errorCode === WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 ? t('workflows.run.waitsForPresetRoom') : null;
    if (waiting?.machineId && assigned.name) {
        const reachable = assigned.reachability === 'unknown' ? undefined : assigned.reachability === 'reachable';
        const start = queued && assigned.nativeState === 'starting' ? t('managedWake.starting', { machine: assigned.name }) : null;
        return presentWorkflowRunMachineWait(waiting.state, { reachable, name: assigned.name, start }) ?? noRoom;
    }
    return machine ? describeComputerStart(machine, controller) : noRoom;
}
